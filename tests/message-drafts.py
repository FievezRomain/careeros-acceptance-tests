import json
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

from fastapi.testclient import TestClient
from sqlalchemy import URL, create_engine

from careeros_communication.adapters.http import create_app
from careeros_communication.adapters.postgresql.migrations.runner import SqlMigrations
from careeros_communication.adapters.postgresql.store import SqlDrafts
from careeros_communication.application.drafts import Actor, Drafts
from careeros_communication.application.startup import StartCommunication

PATH = "/v1/message-drafts"
MESSAGE = {
    "channel": "telegram",
    "recipients": [
        {"reference": "synthetic-recipient-a", "displayName": "Example recipient A"},
        {"reference": "synthetic-recipient-b", "displayName": "Example recipient B"},
    ],
    "body": "  Synthetic relance.\nMerci !  ",
}


def headers(subject="owner", key=1):
    return {
        "Authorization": f"Bearer synthetic-{subject}",
        "Idempotency-Key": f"message-fixture-{key:03d}",
        "X-Correlation-ID": str(UUID(int=key + 100)),
    }


class SyntheticIdentity:
    def verify(self, token):
        accounts = {
            "synthetic-owner": (1, 1, True),
            "synthetic-reader": (1, 1, False),
            "synthetic-account": (1, 2, True),
            "synthetic-tenant": (2, 1, True),
        }
        if token not in accounts:
            raise ValueError("invalid synthetic session")
        tenant, account, write = accounts[token]
        scopes = {"messages:drafts:read"}
        if write:
            scopes.add("messages:drafts:write")
        return Actor(tenant_id=UUID(int=tenant), account_id=UUID(int=account), scopes=frozenset(scopes))


def problem(response, status, code):
    assert response.status_code == status, response.text
    assert response.json()["code"] == code
    assert response.headers["Content-Type"] == "application/problem+json"


def digest(message):
    return sha256(json.dumps(
        message, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
    ).encode("utf-8")).hexdigest()


def scenarios(client):
    body = {"message": MESSAGE}
    created = client.post(PATH, headers=headers(), json=body)
    assert created.status_code == 201, created.text
    old = created.json()
    versions = f"{PATH}/{old['draftId']}/versions"
    previous = f"{versions}/1/preview"
    assert created.headers["Location"] == previous
    assert created.headers["Cache-Control"] == "no-store"
    assert old["state"] == "draft" and old["version"] == 1
    assert old["message"] == MESSAGE and old["contentSha256"] == digest(MESSAGE)
    preview = client.get(previous, headers=headers())
    assert preview.status_code == 200 and preview.json() == old
    assert preview.headers["Cache-Control"] == "no-store"
    print("PASS BR-COM-001 and BR-COM-016: the owned preview reflects the exact draft and remains in draft state.")

    new_message = {
        "channel": "in_app",
        "recipients": [{"reference": "synthetic-recipient-c", "displayName": "Example recipient C"}],
        "body": "Synthetic revision.",
    }
    update = {"message": new_message, "baseVersion": 1}
    revised = client.post(versions, headers=headers(key=2), json=update)
    assert revised.status_code == 201, revised.text
    new = revised.json()
    assert revised.headers["Location"] == f"{versions}/2/preview"
    assert new["draftId"] == old["draftId"] and new["version"] == 2
    assert new["message"] == new_message and new["contentSha256"] == digest(new_message)
    assert new["contentSha256"] != old["contentSha256"]
    assert client.get(previous, headers=headers()).json() == old
    assert client.get(revised.headers["Location"], headers=headers()).json() == new
    problem(client.post(versions, headers=headers(key=3), json=update), 409, "DRAFT_VERSION_CONFLICT")
    print("PASS BR-COM-016: edits create an immutable preview and reject stale bases.")

    replay = client.post(PATH, headers=headers(), json=body)
    assert replay.status_code == 201 and replay.json() == old
    assert replay.headers["Idempotency-Replayed"] == "true"
    replay_update = client.post(versions, headers=headers(key=2), json=update)
    assert replay_update.status_code == 201 and replay_update.json() == new
    problem(client.post(PATH, headers=headers(), json={"message": new_message}), 409, "IDEMPOTENCY_KEY_REUSED")
    problem(client.post(PATH, headers=headers(key=4), json={**body, "send": True}), 422, "VALIDATION_FAILED")
    assert client.get(revised.headers["Location"], headers=headers()).json()["state"] == "draft"
    print("PASS BR-COM-016: replay preserves the exact version and rejects a changed command.")

    for subject in ("account", "tenant"):
        problem(client.get(previous, headers=headers(subject)), 404, "NOT_FOUND")
        problem(client.post(versions, headers=headers(subject), json=update), 404, "NOT_FOUND")
    problem(client.get(previous), 401, "UNAUTHENTICATED")
    problem(client.post(PATH, headers=headers("reader"), json=body), 403, "FORBIDDEN")
    assert client.get(previous, headers=headers("reader")).json() == old
    print("PASS BR-ACC-002 and BR-COM-016: owner, tenant and operation scopes protect drafts.")


def main():
    with TemporaryDirectory() as directory:
        engine = create_engine(URL.create("sqlite", database=str(Path(directory) / "drafts.db")))
        app = create_app(
            Drafts(SqlDrafts(engine), lambda: datetime.now(UTC)),
            StartCommunication(SqlMigrations(engine)), SyntheticIdentity(), engine.dispose,
        )
        with TestClient(app) as client:
            assert client.get("/readyz").status_code == 200
            scenarios(client)


if __name__ == "__main__":
    main()
