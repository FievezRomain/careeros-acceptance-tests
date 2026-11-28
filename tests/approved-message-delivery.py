from datetime import UTC, datetime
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
from careeros_communication.application.startup import StartCommunication

PATH = "/v1/message-drafts"


def uid(number):
    return str(UUID(int=number))


def headers(key, subject="owner"):
    return {
        "Authorization": f"Bearer synthetic-{subject}",
        "Idempotency-Key": f"approved-delivery-{key:03d}",
        "X-Correlation-ID": uid(100 + key),
    }


class SyntheticIdentity:
    def verify(self, token):
        identities = {
            "synthetic-owner": (1, 1, True),
            "synthetic-reader": (1, 1, False),
            "synthetic-other": (1, 2, True),
            "synthetic-other-tenant": (2, 1, True),
        }
        if token not in identities:
            raise ValueError("invalid synthetic identity")
        tenant, account, write = identities[token]
        scopes = {"messages:drafts:read"}
        if write:
            scopes |= {"messages:drafts:write", "messages:drafts:approve", "messages:drafts:deliver"}
        return Actor(tenant_id=UUID(int=tenant), account_id=UUID(int=account), scopes=frozenset(scopes))


def problem(response, status, code):
    assert response.status_code == status, response.text
    assert response.json()["code"] == code


def draft(api, key, *, channel="in_app", recipient=None):
    payload = {
        "channel": channel,
        "recipients": [{"reference": recipient or uid(1), "displayName": "Synthetic account"}],
        "body": "  Synthetic reminder.\nReview the application.  ",
    }
    response = api.post(PATH, headers=headers(key), json={"message": payload})
    assert response.status_code == 201, response.text
    item = response.json()
    return item, f"{PATH}/{item['draftId']}/versions/{item['version']}"


def approve(api, path, digest, key):
    result = api.post(
        f"{path}/approval", headers=headers(key), json={"approved": True, "contentSha256": digest}
    )
    assert result.status_code == 201, result.text
    assert result.headers["Location"] == f"{path}/approval"
    return result.json()


def deliver(api, path, approval, key):
    return api.post(
        f"{path}/deliveries", headers=headers(key), json={"approvalId": approval, "confirmed": True}
    )


def scenarios(api):
    old, old_path = draft(api, 1)
    problem(deliver(api, old_path, uid(99), 2), 409, "APPROVAL_MISMATCH")
    problem(api.post(f"{old_path}/approval", headers=headers(2), json={
        "approved": False, "contentSha256": old["contentSha256"],
    }), 422, "VALIDATION_FAILED")
    problem(api.post(f"{old_path}/approval", headers=headers(2), json={
        "approved": True, "contentSha256": "f" * 64,
    }), 409, "APPROVAL_MISMATCH")
    first = approve(api, old_path, old["contentSha256"], 2)
    assert first["approvedBy"] == uid(1) and first["correlationId"] == uid(102)
    assert api.get(f"{old_path}/approval", headers=headers(1)).json() == first

    changed = api.post(f"{PATH}/{old['draftId']}/versions", headers=headers(3), json={
        "baseVersion": 1, "message": {**old["message"], "body": "Synthetic revised reminder."}
    })
    assert changed.status_code == 201, changed.text
    current = changed.json()
    path = f"{PATH}/{current['draftId']}/versions/2"
    problem(deliver(api, old_path, first["approvalId"], 4), 409, "DRAFT_VERSION_CONFLICT")
    problem(deliver(api, path, first["approvalId"], 4), 409, "APPROVAL_MISMATCH")
    assert api.get(f"{old_path}/approval", headers=headers(1)).json() == first
    approval = approve(api, path, current["contentSha256"], 5)
    problem(api.post(f"{path}/deliveries", headers=headers(6), json={
        "approvalId": approval["approvalId"], "confirmed": False,
    }), 422, "VALIDATION_FAILED")
    print("PASS BR-COM-001 and BR-COM-002: approval, current version and action-time confirmation are enforced.")

    result = deliver(api, path, approval["approvalId"], 6)
    assert result.status_code == 201, result.text
    receipt = result.json()
    assert receipt["outcome"]["status"] == "delivered"
    assert receipt["contentSha256"] == current["contentSha256"] and receipt["version"] == 2
    location = result.headers["Location"]
    inbox = f"/v1/in-app-messages/{receipt['outcome']['inAppMessageId']}"
    assert api.get(location, headers=headers(1)).json() == receipt
    message = api.get(inbox, headers=headers(1))
    assert message.status_code == 200 and message.json()["message"] == current["message"]
    replay = deliver(api, path, approval["approvalId"], 6)
    assert replay.status_code == 201 and replay.json() == receipt
    assert replay.headers["Idempotency-Replayed"] == "true"
    problem(deliver(api, path, approval["approvalId"], 7), 409, "DELIVERY_ALREADY_RECORDED")
    problem(deliver(api, path, uid(98), 6), 409, "IDEMPOTENCY_KEY_REUSED")
    for subject in ("other", "other-tenant"):
        problem(api.get(location, headers=headers(1, subject)), 404, "NOT_FOUND")
        problem(api.get(inbox, headers=headers(1, subject)), 404, "NOT_FOUND")
        problem(api.get(f"{path}/approval", headers=headers(1, subject)), 404, "NOT_FOUND")
    assert api.get(inbox, headers=headers(1, "reader")).status_code == 200
    problem(api.post(f"{path}/deliveries", headers=headers(8, "reader"), json={
        "approvalId": approval["approvalId"], "confirmed": True,
    }), 403, "FORBIDDEN")
    print("PASS BR-COM-003 and BR-ACC-002: one inbox item is created and protected by owner and tenant.")

    for number, input_data, reason in [
        (10, {"recipient": uid(2)}, "RECIPIENT_UNAVAILABLE"),
        (20, {"channel": "telegram"}, "CHANNEL_UNAVAILABLE"),
    ]:
        item, failed_path = draft(api, number, **input_data)
        approved = approve(api, failed_path, item["contentSha256"], number + 1)
        refused = deliver(api, failed_path, approved["approvalId"], number + 2)
        assert refused.status_code == 201, refused.text
        failure = refused.json()
        assert failure["outcome"] == {"status": "failed", "failureCode": reason, "retrySafe": False}
        assert api.get(refused.headers["Location"], headers=headers(1)).json() == failure
        assert deliver(api, failed_path, approved["approvalId"], number + 2).json() == failure
        problem(deliver(api, failed_path, approved["approvalId"], number + 3), 409, "DELIVERY_ALREADY_RECORDED")
    print("PASS BR-COM-004: unavailable destinations have a durable failure receipt with retry safety.")


def main():
    with TemporaryDirectory() as directory:
        engine = create_engine(URL.create("sqlite", database=str(Path(directory) / "delivery.db")))
        registry = SqlDrafts(engine)

        def now():
            return datetime.now(UTC)

        app = create_app(
            Drafts(registry, now), StartCommunication(SqlMigrations(engine)),
            SyntheticIdentity(), engine.dispose,
            deliveries=Deliveries(registry, InAppDelivery(), now),
        )
        with TestClient(app) as api:
            scenarios(api)


if __name__ == "__main__":
    main()
