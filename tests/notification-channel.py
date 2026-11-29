from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

import httpx2
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import URL, create_engine

from careeros_communication.adapters.http import create_app
from careeros_communication.adapters.matching_events import HttpRecommendationEvents
from careeros_communication.adapters.postgresql.migrations.runner import SqlMigrations
from careeros_communication.adapters.postgresql.store import SqlDrafts
from careeros_communication.application.drafts import Actor, Drafts
from careeros_communication.application.notification_sync import RecommendationNotifications
from careeros_communication.application.notifications import Notifications
from careeros_communication.application.startup import StartCommunication
from careeros_communication.application.telegram import TelegramLinks

SYNC = "/v1/internal/recommendation-notifications/sync"
HISTORY = "/v1/notifications"
REQUESTS = "/v1/internal/notification-delivery-requests"
START = "/v1/internal/telegram-link-challenges"
LINK = "/v1/telegram-link"
PREF = "/v1/notification-preferences"
NOW = datetime(2026, 11, 29, 22, 30, tzinfo=UTC)
ACCOUNTS = {"owner": (1, 2), "other": (1, 3), "tenant": (4, 2), "bot": (1, 90), "read": (1, 2)}
CHAT = 8901234


def uid(value):
    return str(UUID(int=value))


def headers(who="owner"):
    return {"Authorization": "Bearer fixture-" + who, "X-Correlation-ID": uid(599)}


class Identity:
    def verify(self, token):
        name = token.removeprefix("fixture-")
        if not token.startswith("fixture-") or name not in ACCOUNTS:
            raise ValueError("unrecognized synthetic identity")
        tenant, owner = ACCOUNTS[name]
        scopes = {
            "notifications:history:read",
            "notifications:telegram:read",
            "notifications:telegram:write",
            "notifications:preferences:read",
            "notifications:preferences:write",
            "notifications:delivery:read",
            "notifications:delivery:write",
            "notifications:recommendations:sync",
            "matching:recommendations:deliver",
        }
        if name == "bot":
            scopes = {"notifications:telegram:bot"}
        if name == "read":
            scopes = {"notifications:history:read"}
        return Actor(account_id=UUID(int=owner), tenant_id=UUID(int=tenant), scopes=frozenset(scopes))


def event(who, number, opportunity, *, when=NOW):
    tenant, owner = ACCOUNTS[who]
    return {
        "specversion": "1.0",
        "id": uid(number),
        "source": "urn:careeros:matching-service",
        "type": "com.careeros.recommendation.created.v1",
        "time": when.isoformat(),
        "correlationid": uid(600 + number),
        "datacontenttype": "application/json",
        "data": {
            "tenantId": uid(tenant),
            "accountId": uid(owner),
            "recommendationId": uid(3000 + opportunity),
            "opportunityVersionId": uid(opportunity),
            "profileSnapshotId": uid(1001),
            "criteriaVersionId": uid(1002),
        },
    }


def start_body(number, chat=CHAT):
    return {"updateId": number, "chatId": chat, "senderId": chat, "chatType": "private"}


def start(client, number, chat=CHAT):
    response = client.post(START, headers=headers("bot"), json=start_body(number, chat))
    assert response.status_code == 201, response.text
    return response.json()


def confirm(client, code, who="owner", approved=True):
    return client.post(LINK + "/confirm", headers=headers(who), json={"code": code, "confirmed": approved})


def link_status(client, who="owner"):
    result = client.get(LINK, headers=headers(who))
    assert result.status_code == 200
    return result.json()


def opt_in(client, who="owner", **settings):
    initial = client.get(PREF, headers=headers(who)).json()
    updated = client.put(PREF, headers=headers(who), json={
        "expectedRevision": initial["revision"],
        "confirmTelegramOptIn": True,
        "settings": {**initial["settings"], "channels": {"inApp": True, "telegram": True}, **settings},
    })
    assert updated.status_code == 200, updated.text


def sync(client, who="owner"):
    result = client.post(SYNC, headers=headers(who))
    assert result.status_code == 200, result.text
    return result.json()


def history(client, who="owner", **params):
    response = client.get(HISTORY, headers=headers(who), params=params)
    assert response.status_code == 200, response.text
    return response.json()


def association(client, clock):
    assert link_status(client) == {"linked": False, "linkedAt": None}
    assert client.post(START, headers=headers(), json=start_body(1)).status_code == 403
    for invalid in ({"chatType": "group"}, {"senderId": CHAT + 1}):
        assert client.post(START, headers=headers("bot"), json={**start_body(1), **invalid}).status_code == 422
    selected = start(client, 1)
    assert len(selected["code"]) == 43
    replay = client.post(START, headers=headers("bot"), json=start_body(1))
    assert replay.status_code == 201 and replay.json() == selected
    assert replay.headers["Idempotency-Replayed"] == "true"
    assert client.post(START, headers=headers("bot"), json=start_body(1, CHAT + 1)).status_code == 409

    code = selected["code"]
    assert client.post(LINK + "/confirm", json={"code": code, "confirmed": True}).status_code == 401
    assert confirm(client, code, approved=False).status_code == 422
    assert confirm(client, code, who="read").status_code == 403
    success = confirm(client, code)
    assert success.status_code == 200 and success.json() == {"linked": True, "linkedAt": "2026-11-29T22:30:00Z"}
    assert str(CHAT) not in success.text
    assert confirm(client, code, who="other").status_code == 404
    assert link_status(client, "other")["linked"] is False
    assert link_status(client, "tenant")["linked"] is False

    blocked = start(client, 2)
    assert confirm(client, blocked["code"], "tenant").status_code == 409
    expired = start(client, 3, CHAT + 1)
    clock[0] += timedelta(minutes=11)
    assert confirm(client, expired["code"], "other").status_code == 404
    start(client, 4, CHAT + 2)
    replay = client.post(START, headers=headers("bot"), json=start_body(3, CHAT + 1))
    assert replay.status_code == 409
    assert confirm(client, expired["code"], "other").status_code == 404
    print("PASS BR-COM-014 / BR-ACC-002: trusted private bot start, confirmation, expiry and exclusive linkage.")


def owned_history(client, upstream, calls):
    upstream["other"] = [event("tenant", 110, 21)]
    assert client.post(SYNC, headers=headers("other")).status_code == 503
    assert history(client, "other")["items"] == []
    assert client.post(SYNC, headers=headers("read")).status_code == 403
    source = event("other", 120, 23)
    source['data']['syntheticAnnotation'] = 'Synthetic unneeded upstream details'
    upstream["other"] = [source, source, event("other", 122, 25)]
    result = sync(client, "other")
    assert result == {
        "processed": 3, "notificationsCreated": 2, "nextOffset": 3,
        "mayHaveMore": False, "deliveryRequestIds": [],
    }
    assert calls[-1] == ("other", 0)
    replay = sync(client, "other")
    assert replay["processed"] == 0 and replay["nextOffset"] == 3
    assert calls[-1] == ("other", 3)
    newest = history(client, "other", pageSize=1)
    assert newest["nextCursor"] is not None
    next_page = history(client, "other", pageSize=1, cursor=newest["nextCursor"])
    assert next_page["nextCursor"] is None
    assert {row["targetPath"] for row in newest["items"] + next_page["items"]} == {
        "/app/jobs/" + uid(23), "/app/jobs/" + uid(25),
    }
    assert newest["items"][0]["reason"] == "new_matching_opportunity"
    assert str(CHAT) not in repr(newest) and 'Synthetic unneeded upstream details' not in repr(newest)
    assert history(client, "owner")["items"] == []
    assert history(client, "tenant")["items"] == []
    foreign_cursor = client.get(HISTORY, headers=headers("tenant"), params={"cursor": newest["nextCursor"]})
    assert foreign_cursor.status_code == 400
    print("PASS BR-COM-008/009/011 and BR-ACC-002: private history, source provenance and replay-safe offsets.")


def delivery(client, upstream, clock):
    opt_in(client, "tenant")
    upstream["tenant"] = [event("tenant", 150, 80, when=clock[0])]
    assert sync(client, "tenant")["deliveryRequestIds"] == []
    missing = history(client, "tenant")["items"][0]
    assert missing["telegramState"] == "link_required" and missing["deliveryRequestId"] is None

    opt_in(client, timezone="Europe/Paris", quietHours={"start": "22:00", "end": "07:00"},
           digest={"mode": "daily", "at": "06:00"})
    upstream["owner"] = [event("owner", 160, 90, when=clock[0]), event("owner", 161, 91, when=clock[0])]
    result = sync(client)
    assert result["notificationsCreated"] == 2 and len(result["deliveryRequestIds"]) == 1
    request_id = result["deliveryRequestIds"][0]
    path = f"{REQUESTS}/{request_id}"
    assert history(client)["items"] == []
    assert client.get(path, headers=headers()).status_code == 409
    assert client.get(path, headers=headers("other")).status_code == 404
    assert client.get(path, headers=headers("tenant")).status_code == 404
    assert client.get(path, headers=headers("read")).status_code == 403

    clock[0] = datetime(2026, 11, 30, 6, tzinfo=UTC)
    items = history(client)["items"]
    assert len(items) == 2 and {item["deliveryRequestId"] for item in items} == {request_id}
    request = client.get(path, headers=headers())
    assert request.status_code == 200, request.text
    assert request.json() == {
        "requestId": request_id, "channel": "telegram", "recipientReference": str(CHAT),
        "reason": "new_matching_opportunity", "targetPath": "/app/jobs",
        "notificationCount": 2, "availableAt": "2026-11-30T06:00:00Z",
    }
    prefs = client.get(PREF, headers=headers()).json()
    off = client.put(PREF, headers=headers(), json={
        "expectedRevision": prefs["revision"],
        "settings": {**prefs["settings"], "channels": {"inApp": True, "telegram": False}},
    })
    assert off.status_code == 200 and client.get(path, headers=headers()).status_code == 409

    clock[0] += timedelta(seconds=1)
    opt_in(client, quietHours=None, digest={"mode": "immediate"})
    assert client.get(path, headers=headers()).status_code == 409
    upstream["owner"].append(event("owner", 163, 93, when=clock[0]))
    fresh_id = sync(client)["deliveryRequestIds"][0]
    fresh_path = f"{REQUESTS}/{fresh_id}"
    assert client.get(fresh_path, headers=headers()).status_code == 200
    assert client.delete(LINK, headers=headers()).status_code == 204
    assert link_status(client)["linked"] is False
    assert client.get(PREF, headers=headers()).json()["settings"]["channels"]["telegram"] is True
    assert client.get(fresh_path, headers=headers()).status_code == 409
    assert {item["telegramState"] for item in history(client)["items"]} == {"unavailable"}
    assert len(history(client)["items"]) == 3
    print("PASS BR-COM-008/010/012/014/015/017: digest routing is minimized and checks current consent and link.")


def telegram_attempts(client, upstream, clock):
    assert confirm(client, start(client, 20)["code"]).status_code == 200
    for index in range(5):
        upstream["owner"].append(event("owner", 200 + index, 400 + index, when=clock[0]))
    requests = sync(client)["deliveryRequestIds"]
    assert len(requests) == 5

    def path(index):
        return f"{REQUESTS}/{requests[index]}/claims"

    def claim(index, who="owner", expected=200):
        response = client.post(path(index), headers=headers(who))
        assert response.status_code == expected, response.text
        return response.json()

    def report(index, claim_id, result, who="owner", expected=200):
        response = client.post(f"{path(index)}/{claim_id}/result", headers=headers(who), json=result)
        assert response.status_code == expected, response.text
        return response.json()

    def state(index):
        item = next(row for row in history(client)["items"] if row["deliveryRequestId"] == requests[index])
        assert item["reason"] == "new_matching_opportunity"
        assert item["targetPath"] == "/app/jobs/" + uid(400 + index)
        assert str(CHAT) not in repr(item)
        return item["telegramState"]

    for who, status in (("other", 404), ("tenant", 404), ("read", 403)):
        claim(0, who=who, expected=status)
    with ThreadPoolExecutor(max_workers=2) as relay:
        overlapping = list(relay.map(claim, (0, 0)))
    assert sorted(reply["state"] for reply in overlapping) == ["granted", "sending"]
    first = next(reply for reply in overlapping if reply["state"] == "granted")
    assert first["attempt"] == 1
    assert first["request"]["recipientReference"] == str(CHAT)
    assert claim(0) == {"state": "sending", "retryAt": None}
    assert state(0) == "sending"
    retry = {"outcome": "rate_limited", "retryAfterSeconds": 15}
    for who, status in (("other", 404), ("tenant", 404), ("read", 403)):
        report(0, first["claimId"], retry, who=who, expected=status)
    report(0, first["claimId"], {**retry, "retryAfterSeconds": 0}, expected=422)
    scheduled = report(0, first["claimId"], retry)
    assert scheduled["state"] == "retry_scheduled" and state(0) == "retry_scheduled"
    assert claim(0) == scheduled
    assert report(0, first["claimId"], retry) == scheduled

    clock[0] += timedelta(seconds=15)
    second = claim(0)
    assert second["state"] == "granted" and second["attempt"] == 2
    assert second["claimId"] != first["claimId"]
    assert report(0, first["claimId"], {"outcome": "failed"}, expected=409)["code"] == (
        "NOTIFICATION_DELIVERY_RESULT_CONFLICT"
    )
    success = {"outcome": "delivered", "providerMessageId": 100}
    assert report(0, second["claimId"], success) == {"state": "delivered", "retryAt": None}
    assert claim(0) == report(0, second["claimId"], success)
    assert state(0) == "delivered"

    failed = claim(1)
    assert report(1, failed["claimId"], {"outcome": "failed"})["state"] == "failed"
    assert state(1) == "failed" and claim(1)["state"] == "failed"

    in_flight = claim(2)
    assert in_flight["state"] == "granted"
    clock[0] += timedelta(minutes=2)
    assert claim(2) == {"state": "uncertain", "retryAt": None} and state(2) == "uncertain"
    assert report(2, in_flight["claimId"], {"outcome": "uncertain"}) == claim(2)

    for number in range(1, 4):
        attempt = claim(3)
        assert attempt["state"] == "granted" and attempt["attempt"] == number
        capped = report(3, attempt["claimId"], retry)
        clock[0] += timedelta(seconds=15)
    assert capped == {"state": "failed", "retryAt": None} and claim(3) == capped
    assert state(3) == "failed"

    wait = claim(4)
    assert report(4, wait["claimId"], retry)["state"] == "retry_scheduled"
    assert client.delete(LINK, headers=headers()).status_code == 204
    clock[0] += timedelta(seconds=15)
    claim(4, expected=409)
    assert state(4) == "unavailable"
    assert [state(index) for index in range(4)] == ["delivered", "failed", "uncertain", "failed"]
    print("PASS BR-COM-012/013/018 and BR-ACC-002: single claims, safe retries and owned history outcomes.")


def main():
    clock = [NOW]
    upstream = {"owner": [], "other": [], "tenant": []}
    calls = []

    def matching(req):
        assert req.url.path == "/v1/internal/recommendation-events"
        assert req.headers["X-Correlation-ID"] == uid(599)
        owner = req.headers["Authorization"].removeprefix("Bearer fixture-")
        assert owner in upstream
        offset = int(req.url.params["offset"])
        calls.append((owner, offset))
        assert req.url.params["limit"] == "50"
        return httpx2.Response(200, json={"items": upstream[owner][offset:offset + 50]})

    with TemporaryDirectory() as directory, httpx2.Client(transport=httpx2.MockTransport(matching)) as http:
        engine = create_engine(URL.create("sqlite", database=str(Path(directory) / "notifications.db")))
        registry = SqlDrafts(engine)
        now = lambda: clock[0]
        api = create_app(
            Drafts(registry, now), StartCommunication(SqlMigrations(engine)), Identity(), engine.dispose,
            notifications=Notifications(registry, now),
            recommendation_notifications=RecommendationNotifications(
                registry, HttpRecommendationEvents(http, "https://matching.example.invalid"), now
            ),
            telegram_links=TelegramLinks(registry, now, SecretStr("synthetic-signing-material-for-fixtures-only")),
        )
        with TestClient(api) as client:
            assert client.get("/readyz").status_code == 200
            association(client, clock)
            owned_history(client, upstream, calls)
            delivery(client, upstream, clock)
            telegram_attempts(client, upstream, clock)


if __name__ == "__main__":
    main()
