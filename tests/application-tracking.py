from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

import httpx2
from fastapi.testclient import TestClient
from sqlalchemy import URL, create_engine

from careeros_application.adapters.http import create_app
from careeros_application.adapters.jobs import HttpOwnedOpportunities
from careeros_application.adapters.postgresql.migrations.runner import SqlMigrations
from careeros_application.adapters.postgresql.store import SqlDrafts
from careeros_application.application.drafts import Actor, Drafts
from careeros_application.application.startup import StartApplication
from careeros_application.application.tracking import StatusTracking

PATH = "/v1/applications"


def uid(value):
    return str(UUID(int=value))


def headers(key, subject="owner"):
    return {
        "Authorization": f"Bearer synthetic-{subject}",
        "Idempotency-Key": f"synthetic-tracking-{key:03d}",
        "X-Correlation-ID": uid(100 + key),
    }


class SyntheticIdentity:
    def verify(self, token):
        identities = {
            "synthetic-owner": (1, 1, True),
            "synthetic-reader": (1, 1, False),
            "synthetic-account": (1, 2, True),
            "synthetic-tenant": (2, 1, True),
        }
        if token not in identities:
            raise ValueError("invalid synthetic identity")
        tenant, account, write = identities[token]
        scopes = {"applications:read"}
        if write:
            scopes |= {"applications:write", "jobs:read"}
        return Actor(account_id=UUID(int=account), tenant_id=UUID(int=tenant), scopes=frozenset(scopes))


def post(client, resource, key, body, subject="owner"):
    return client.post(f"{resource}/transitions", headers=headers(key, subject), json=body)


def record(client, resource, key, body):
    response = post(client, resource, key, body)
    assert response.status_code == 201, response.text
    assert response.headers["Location"] == f"{resource}/history/{response.json()['transitionId']}"
    return response


def problem(response, status, code):
    assert response.status_code == status, response.text
    assert response.json()["code"] == code
    assert response.headers["Content-Type"] == "application/problem+json"


def move(status, **kwargs):
    return {"kind": "transition", "status": status, **kwargs}


def draft(client, key):
    response = client.post(PATH, headers=headers(key), json={"opportunityVersionId": uid(20)})
    assert response.status_code == 201, response.text
    return response.headers["Location"]


def scenarios(client):
    resource = draft(client, 1)
    ready = record(client, resource, 2, move("ready_for_approval")).json()
    problem(post(client, resource, 3, move("submitted")), 409, "SUBMISSION_CONFIRMATION_REQUIRED")
    assert client.get(resource, headers=headers(1)).json()["status"] == "ready_for_approval"
    confirmed = move("submitted", confirmSubmitted=True, note="Manually reported submission.")
    submitted = record(client, resource, 3, confirmed).json()
    assert submitted["phase"] == 1 and submitted["position"] == 2
    assert submitted["previousStatus"] == "ready_for_approval" and submitted["status"] == "submitted"
    assert submitted["submissionConfirmed"] is True
    assert submitted["source"] == "manual" and submitted["reportedBy"] == uid(1)
    assert submitted["note"] == confirmed["note"] and submitted["correlationId"] == uid(103)
    assert datetime.fromisoformat(submitted["reportedAt"]).tzinfo is not None
    replay = record(client, resource, 3, confirmed)
    assert replay.headers["Idempotency-Replayed"] == "true" and replay.json() == submitted
    problem(post(client, resource, 3, {**confirmed, "note": "Another note."}), 409, "IDEMPOTENCY_KEY_REUSED")
    print("PASS BR-APP-003 and BR-APP-004: submission needs confirmation and yields one actor-stamped history entry.")

    interview_response = record(client, resource, 4, move("interview"))
    interview = interview_response.json()
    correction = {"kind": "correction", "status": "acknowledged", "correctsTransitionId": interview["transitionId"]}
    problem(
        post(client, resource, 5, {**correction, "correctsTransitionId": ready["transitionId"]}),
        409, "STALE_CORRECTION",
    )
    corrected = record(client, resource, 5, correction).json()
    assert corrected["previousStatus"] == "interview" and corrected["status"] == "acknowledged"
    assert corrected["correctsTransitionId"] == interview["transitionId"]
    assert client.get(interview_response.headers["Location"], headers=headers(1)).json() == interview
    assert client.get(resource, headers=headers(1)).json()["status"] == "acknowledged"
    print("PASS BR-APP-009: correction appends a linked record and preserves the original status entry.")

    closed = record(client, resource, 6, move("rejected")).json()
    problem(post(client, resource, 7, move("draft")), 409, "INVALID_TRANSITION")
    problem(
        post(client, resource, 7, {"kind": "correction", "status": "acknowledged",
             "correctsTransitionId": closed["transitionId"]}),
        409, "INVALID_TRANSITION",
    )
    second = draft(client, 8)
    problem(post(client, resource, 7, {"kind": "reopen"}), 409, "ACTIVE_APPLICATION_EXISTS")
    reopened = record(client, resource, 7, {"kind": "reopen", "confirmSeparateApplication": True}).json()
    assert reopened["phase"] == 2 and reopened["kind"] == "reopen"
    assert reopened["previousStatus"] == "rejected" and reopened["status"] == "draft"
    assert reopened["separateApplicationConfirmed"] is True
    assert client.get(resource, headers=headers(1)).json()["status"] == "draft"
    print("PASS BR-APP-005 and BR-APP-001: reopening preserves the closed phase and protects group uniqueness.")

    history = f"{resource}/history"
    expected = [ready, submitted, interview, corrected, closed, reopened]
    entries = []
    params = {"pageSize": 2}
    while True:
        page = client.get(history, headers=headers(1), params=params)
        assert page.status_code == 200, page.text
        entries += page.json()["items"]
        cursor = page.json()["page"]["nextCursor"]
        if cursor is None:
            break
        assert cursor == entries[-1]["transitionId"]
        assert len(entries) < len(expected)
        params["cursor"] = cursor
    assert entries == expected
    problem(
        client.get(f"{second}/history", headers=headers(1), params={"cursor": ready["transitionId"]}),
        400, "INVALID_HISTORY_CURSOR",
    )
    for subject in ("account", "tenant"):
        problem(client.get(history, headers=headers(1, subject)), 404, "NOT_FOUND")
        problem(client.get(f"{history}/{ready['transitionId']}", headers=headers(1, subject)), 404, "NOT_FOUND")
        problem(post(client, resource, 9, move("ready_for_approval"), subject), 404, "NOT_FOUND")
    problem(post(client, resource, 9, move("ready_for_approval"), "reader"), 403, "FORBIDDEN")
    assert client.get(history, headers=headers(1, "reader")).json()["items"] == expected
    print("PASS BR-APP-003 and BR-ACC-002: paging, audit lookup and write scopes are owner-scoped.")


def main():
    calls = []

    def jobs(request):
        calls.append(request.url.path)
        return httpx2.Response(200, json={"opportunityId": uid(20), "groupId": uid(10)})

    with TemporaryDirectory() as directory, httpx2.Client(transport=httpx2.MockTransport(jobs)) as client:
        engine = create_engine(URL.create("sqlite", database=str(Path(directory) / "app.db")))
        registry = SqlDrafts(engine)

        def now():
            return datetime.now(UTC)

        app = create_app(
            Drafts(registry, HttpOwnedOpportunities(client, "https://jobs.example.invalid"), now),
            StartApplication(SqlMigrations(engine)), SyntheticIdentity(), engine.dispose,
            tracking=StatusTracking(registry, now),
        )
        with TestClient(app) as api:
            scenarios(api)
            assert calls == [f"/v1/jobs/{uid(20)}", f"/v1/jobs/{uid(20)}"]


if __name__ == "__main__":
    main()
