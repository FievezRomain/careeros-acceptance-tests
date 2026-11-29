from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

from fastapi.testclient import TestClient
from sqlalchemy import URL, create_engine

from careeros_communication.adapters.http import create_app
from careeros_communication.adapters.in_app import InAppDelivery
from careeros_communication.adapters.postgresql.migrations.runner import SqlMigrations
from careeros_communication.adapters.postgresql.store import SqlDrafts
from careeros_communication.application.delivery import Deliveries
from careeros_communication.application.drafts import Actor, Drafts
from careeros_communication.application.notifications import Notifications
from careeros_communication.application.startup import StartCommunication

PREFERENCES = "/v1/notification-preferences"
PLANS = "/v1/internal/notification-plans"
MESSAGES = "/v1/message-drafts"
START = datetime(2026, 11, 29, 22, 30, tzinfo=UTC)


def uid(value):
    return str(UUID(int=value))


def headers(subject="owner", number=100):
    return {
        "Authorization": "Bearer fixture-" + subject,
        "X-Correlation-ID": uid(5000 + number),
        "Idempotency-Key": f"notification-fixture-{number}",
    }


class Identity:
    def verify(self, token):
        identities = {
            "fixture-owner": (1, 2),
            "fixture-other": (1, 3),
            "fixture-tenant": (4, 2),
            "fixture-read": (1, 2),
        }
        if token not in identities:
            raise ValueError("unrecognized synthetic identity")
        tenant, account = identities[token]
        scopes = {"notifications:preferences:read"}
        if token != "fixture-read":
            scopes.update({
                "notifications:preferences:write",
                "notifications:plans:write",
                "notifications:plans:read",
                "messages:drafts:write",
                "messages:drafts:approve",
                "messages:drafts:deliver",
                "messages:drafts:read",
            })
        return Actor(tenant_id=UUID(int=tenant), account_id=UUID(int=account), scopes=frozenset(scopes))


def configure(client, current, *, confirmed=False, subject="owner", **changes):
    request = {
        "expectedRevision": current["revision"],
        "settings": {**current["settings"], **changes},
        "confirmTelegramOptIn": confirmed,
    }
    return client.put(PREFERENCES, headers=headers(subject), json=request)


def candidate(number, *, subject=20, equivalent=30, category="relevant_opportunities", when=START):
    return {
        "eventId": uid(number),
        "subjectId": uid(subject),
        "equivalenceId": uid(equivalent),
        "category": category,
        "occurredAt": when.isoformat(),
    }


def plan(client, command, *, subject="owner", number=100):
    result = client.post(PLANS, headers=headers(subject, number), json=command)
    assert result.status_code == 201, result.text
    assert result.headers["Location"] == f"{PLANS}/{command['eventId']}"
    return result


def config_state(client, subject="owner"):
    response = client.get(PREFERENCES, headers=headers(subject))
    assert response.status_code == 200, response.text
    return response.json()


def effective(client, event, subject="owner"):
    response = client.get(f"{PLANS}/{event['eventId']}", headers=headers(subject))
    assert response.status_code == 200, response.text
    return response.json()


def private_inbox_message(client):
    message = {"channel": "in_app", "recipients": [{"reference": uid(2), "displayName": "Synthetic Owner"}],
               "body": "A synthetic approved message."}
    created = client.post(MESSAGES, headers=headers(number=11), json={"message": message})
    assert created.status_code == 201, created.text
    draft = created.json()
    version = f"{MESSAGES}/{draft['draftId']}/versions/{draft['version']}"
    approved = client.post(version + "/approval", headers=headers(number=12),
                           json={"approved": True, "contentSha256": draft["contentSha256"]})
    assert approved.status_code == 201, approved.text
    delivered = client.post(version + "/deliveries", headers=headers(number=13),
                            json={"confirmed": True, "approvalId": approved.json()["approvalId"]})
    assert delivered.status_code == 201, delivered.text
    return "/v1/in-app-messages/" + delivered.json()["outcome"]["inAppMessageId"]


def consent_and_isolation(client, clock):
    defaults = config_state(client)
    assert defaults["revision"] == 0
    assert defaults["settings"]["channels"] == {"inApp": True, "telegram": False}
    assert defaults["telegramConsentedAt"] is None
    assert client.get(PREFERENCES).status_code == 401
    assert client.post(PLANS, headers=headers("read"), json=candidate(10)).status_code == 403

    channels = {"inApp": True, "telegram": True}
    categories = {"relevantOpportunities": True, "applicationUpdates": False, "followUps": True}
    missing = configure(client, defaults, channels=channels)
    assert missing.status_code == 409 and missing.json()["code"] == "TELEGRAM_CONSENT_REQUIRED"
    assert config_state(client) == defaults
    inbox = private_inbox_message(client)
    granted = configure(client, defaults, confirmed=True, channels=channels, categories=categories)
    assert granted.status_code == 200, granted.text
    current = granted.json()
    assert current["revision"] == 1 and current["telegramConsentedAt"] == "2026-11-29T22:30:00Z"
    assert configure(client, defaults, confirmed=True, channels=channels, categories=categories).json() == current
    assert configure(client, defaults, timezone="Europe/Paris").status_code == 409

    event = candidate(100)
    result = plan(client, event).json()
    assert result["outcome"]["channels"] == ["in_app", "telegram"]
    assert result["outcome"]["telegramLinkRequired"] is True
    blocked = plan(client, candidate(101, category="application_updates")).json()
    assert blocked["outcome"] == {"status": "suppressed", "reason": "category_disabled"}
    assert plan(client, candidate(102, category="follow_ups")).json()["outcome"]["status"] == "scheduled"
    for outsider in ("other", "tenant"):
        assert config_state(client, outsider) == defaults
        assert client.get(f"{PLANS}/{event['eventId']}", headers=headers(outsider)).status_code == 404

    off = configure(client, current, channels={"inApp": False, "telegram": False})
    assert off.status_code == 200 and off.json()["telegramConsentedAt"] is None
    snapshot = effective(client, event)
    assert snapshot["plan"] == result and snapshot["channels"] == [] and snapshot["availableAt"] is None
    assert plan(client, candidate(103)).json()["outcome"]["reason"] == "channels_disabled"
    assert client.get(inbox, headers=headers()).status_code == 200
    clock[0] += timedelta(minutes=5)
    reenabled = configure(client, off.json(), confirmed=True, channels=channels)
    assert reenabled.status_code == 200
    assert effective(client, event)["channels"] == ["in_app"]
    print("PASS BR-ACC-002/005 and BR-COM-007/012: independent preferences, explicit consent and opt-out.")


def equivalent_events(client, clock):
    clock[0] = START
    owner = "other"
    first = candidate(200)
    base = plan(client, first, subject=owner)
    assert base.json()["outcome"]["status"] == "scheduled"
    identical = plan(client, first, subject=owner, number=101)
    assert identical.headers["Idempotency-Replayed"] == "true" and identical.json() == base.json()
    conflict = client.post(PLANS, headers=headers(owner), json={**first, "subjectId": uid(31)})
    assert conflict.status_code == 409 and conflict.json()["code"] == "NOTIFICATION_EVENT_REUSED"
    earlier = candidate(201, when=START - timedelta(minutes=10))
    assert plan(client, earlier, subject=owner).json()["outcome"] == {
        "status": "grouped", "plannedEventId": first["eventId"]
    }
    later = candidate(202, when=START + timedelta(minutes=16))
    assert plan(client, later, subject=owner).json()["outcome"]["status"] == "scheduled"
    assert plan(client, candidate(203, equivalent=32), subject=owner).json()["outcome"]["status"] == "scheduled"
    assert plan(client, first, subject="tenant").json()["outcome"]["status"] == "scheduled"
    rejected = client.post(PLANS, headers=headers(owner), json={**first, "messageBody": "synthetic prohibited text"})
    assert rejected.status_code == 422 and "synthetic prohibited text" not in rejected.text
    print("PASS BR-COM-009: equivalent activities, out-of-order arrival and safe replays are owner scoped.")


def quiet_and_digest(client, clock):
    clock[0] = START
    owner = "tenant"
    current = config_state(client, owner)
    pending = candidate(299, subject=40)
    assert plan(client, pending, subject=owner).json()["outcome"]["availableAt"] == "2026-11-29T22:30:00Z"
    quiet = configure(client, current, subject=owner, timezone="Europe/Paris",
                      quietHours={"start": "22:00", "end": "07:00"})
    assert quiet.status_code == 200, quiet.text
    after_quiet = "2026-11-30T06:00:00Z"
    assert effective(client, pending, subject=owner)["availableAt"] == after_quiet
    one = candidate(300, subject=41)
    assert plan(client, one, subject=owner).json()["outcome"]["availableAt"] == after_quiet

    daily = configure(client, quiet.json(), subject=owner, digest={"mode": "daily", "at": "06:00"})
    assert daily.status_code == 200, daily.text
    two = plan(client, candidate(301, subject=42), subject=owner).json()
    three = plan(client, candidate(302, subject=43), subject=owner).json()
    assert two["outcome"]["availableAt"] == three["outcome"]["availableAt"] == after_quiet
    assert two["outcome"]["digestId"] is not None and two["outcome"]["digestId"] == three["outcome"]["digestId"]
    clock[0] = datetime(2026, 11, 30, 5, 30, tzinfo=UTC)
    still_in_digest = plan(client, candidate(305, subject=45, when=clock[0]), subject=owner).json()
    assert still_in_digest["outcome"]["availableAt"] == after_quiet
    assert still_in_digest["outcome"]["digestId"] == two["outcome"]["digestId"]
    clock[0] = datetime(2026, 11, 30, 8, tzinfo=UTC)
    next_day = plan(client, candidate(303, subject=44, when=clock[0]), subject=owner).json()
    assert next_day["outcome"]["availableAt"] == "2026-12-01T06:00:00Z"
    assert next_day["outcome"]["digestId"] != two["outcome"]["digestId"]
    for changes in (
        {"quietHours": {"start": "22:00", "end": "22:00"}},
        {"digest": {"mode": "daily", "at": "24:00"}},
        {"timezone": "Synthetic/Invalid"},
    ):
        assert configure(client, daily.json(), subject=owner, **changes).status_code == 422
    assert config_state(client, owner) == daily.json()
    print("PASS BR-COM-010/017: quiet hours defer all candidates and daily digests group by local delivery window.")


def main():
    clock = [START]
    with TemporaryDirectory() as directory:
        engine = create_engine(URL.create("sqlite", database=str(Path(directory) / "notifications.db")))
        registry = SqlDrafts(engine)
        now = lambda: clock[0]
        app = create_app(
            Drafts(registry, now),
            StartCommunication(SqlMigrations(engine)),
            Identity(),
            engine.dispose,
            deliveries=Deliveries(registry, InAppDelivery(), now),
            notifications=Notifications(registry, now),
        )
        with TestClient(app) as client:
            assert client.get("/readyz").status_code == 200
            consent_and_isolation(client, clock)
            equivalent_events(client, clock)
            quiet_and_digest(client, clock)


if __name__ == "__main__":
    main()
