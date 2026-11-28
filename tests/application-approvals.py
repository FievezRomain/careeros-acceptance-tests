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
from careeros_application.adapters.resumes import HttpResumeReviews
from careeros_application.application.approvals import Approvals
from careeros_application.application.drafts import Actor, Drafts
from careeros_application.application.startup import StartApplication

PATH = "/v1/applications"
JOB = "https://jobs.example.invalid"
RESUME = "https://resume.example.invalid"
APPROVED_AT = "2026-11-28T10:00:00Z"


def uid(value):
    return str(UUID(int=value))


def headers(subject="owner", key=1):
    return {
        "Authorization": f"Bearer synthetic-{subject}",
        "Idempotency-Key": f"synthetic-approval-{key:03d}",
        "X-Correlation-ID": uid(key + 100),
    }


class SyntheticIdentity:
    def verify(self, token):
        identities = {
            "synthetic-owner": (1, 1),
            "synthetic-reader": (1, 1),
            "synthetic-other-account": (1, 2),
            "synthetic-other-tenant": (2, 1),
        }
        if token not in identities:
            raise ValueError("invalid synthetic identity")
        tenant, account = identities[token]
        scopes = {"applications:read", "applications:write", "jobs:read"}
        if token != "synthetic-reader":
            scopes |= {"applications:approve", "resume:versions:read", "profile:read"}
        return Actor(account_id=UUID(int=account), tenant_id=UUID(int=tenant), scopes=frozenset(scopes))


def command(number=1, digest="a", offer=20):
    return {
        "approved": True,
        "package": {
            "opportunityVersionId": uid(offer),
            "resumeId": uid(8),
            "resumeVersion": number,
            "pdfSha256": digest * 64,
        },
    }


def assert_problem(response, status, code):
    assert response.status_code == status, response.text
    assert response.json()["code"] == code
    assert response.headers["Content-Type"] == "application/problem+json"


def scenarios(client, state):
    draft = client.post(PATH, headers=headers(), json={"opportunityVersionId": uid(20)})
    assert draft.status_code == 201, draft.text
    resource = draft.headers["Location"]
    approvals = f"{resource}/approvals"
    for body in ({**command(), "approved": False}, {**command(), "approved": 1}, {"package": command()["package"]}):
        assert_problem(client.post(approvals, headers=headers(), json=body), 422, "VALIDATION_FAILED")
    assert_problem(client.post(approvals, headers=headers(), json=command(offer=21)), 409, "PACKAGE_MISMATCH")
    assert state["calls"] == []
    assert_problem(client.post(approvals, headers=headers(), json=command(digest="e")), 409, "PACKAGE_MISMATCH")
    assert_problem(client.post(approvals, headers=headers(), json=command(4, "d")), 404, "NOT_FOUND")
    state["offer"] = 21
    assert_problem(client.post(approvals, headers=headers(), json=command()), 409, "PACKAGE_MISMATCH")
    state["offer"] = 20
    state["hasApproval"] = False
    assert_problem(client.post(approvals, headers=headers(), json=command()), 409, "RESUME_NOT_ELIGIBLE")
    state["hasApproval"] = True
    state["current"] = False
    assert_problem(client.post(approvals, headers=headers(), json=command()), 409, "RESUME_NOT_ELIGIBLE")
    assert client.get(resource, headers=headers()).json()["status"] == "draft"
    state["current"] = True
    print("PASS BR-APP-010: missing consent, concealed evidence, mismatched pins and stale PDF are refused.")

    approved = client.post(approvals, headers=headers(), json=command())
    assert approved.status_code == 201, approved.text
    receipt = approved.json()
    location = approved.headers["Location"]
    assert location == f"{approvals}/{receipt['approvalId']}"
    assert receipt["applicationId"] == draft.json()["applicationId"]
    assert receipt["package"] == command()["package"]
    assert receipt["profileSnapshotId"] == uid(31)
    assert receipt["resumeApprovedAt"] == APPROVED_AT
    assert receipt["approvedBy"] == uid(1)
    assert receipt["correlationId"] == uid(101)
    datetime.fromisoformat(receipt["approvedAt"])
    assert client.get(location, headers=headers()).json() == receipt
    assert client.get(resource, headers=headers()).json()["status"] == "ready_for_approval"
    print("PASS BR-APP-010: explicit consent records exact package, actor, time and evidence without submitting.")

    state["current"] = False
    call_count = len(state["calls"])
    replay = client.post(approvals, headers=headers(key=1), json=command())
    assert replay.status_code == 201 and replay.json() == receipt
    assert replay.headers["Idempotency-Replayed"] == "true" and replay.headers["Location"] == location
    assert len(state["calls"]) == call_count
    assert_problem(
        client.post(approvals, headers=headers(key=1), json=command(2, "b")), 409, "IDEMPOTENCY_KEY_REUSED"
    )
    state["current"] = True
    replacement = client.post(approvals, headers=headers(key=2), json=command(2, "b"))
    assert replacement.status_code == 201, replacement.text
    assert replacement.headers["Location"] != location
    assert replacement.json()["package"] == command(2, "b")["package"]
    assert replacement.json()["profileSnapshotId"] == uid(32)
    assert client.get(location, headers=headers()).json() == receipt
    print("PASS BR-APP-010 and BR-PRO-006: regeneration and replay preserve historical approval evidence.")

    call_count = len(state["calls"])
    for subject in ("other-account", "other-tenant"):
        assert_problem(client.post(approvals, headers=headers(subject), json=command()), 404, "NOT_FOUND")
        assert_problem(client.get(location, headers=headers(subject)), 404, "NOT_FOUND")
    assert_problem(client.post(approvals, headers=headers("reader"), json=command()), 403, "FORBIDDEN")
    assert client.get(location, headers=headers("reader")).json() == receipt
    assert len(state["calls"]) == call_count
    print("PASS BR-APP-010 and BR-ACC-002: account, tenant and scope boundaries precede resume delegation.")


def main():
    state = {"current": True, "hasApproval": True, "offer": 20, "calls": []}

    def upstream(request):
        if request.url.host == "jobs.example.invalid":
            return httpx2.Response(200, json={"opportunityId": uid(20), "groupId": uid(10)})
        assert request.headers["Authorization"] == "Bearer synthetic-owner"
        UUID(request.headers["X-Correlation-ID"])
        state["calls"].append(request.url.path)
        segments = request.url.path.split("/")
        assert segments[3] == uid(8) and segments[-1] == "review"
        number = int(segments[5])
        if number == 4:
            return httpx2.Response(404)
        digest = {1: "a", 2: "b"}[number] * 64
        return httpx2.Response(200, json={
            "version": {
                "resumeId": uid(8), "version": number, "opportunityVersionId": uid(state["offer"]),
                "profileSnapshotId": uid(30 + number), "artifacts": [{"format": "pdf", "sha256": digest}],
            },
            "current": state["current"], "eligibleForPackage": state["current"],
            "approval": {"approvedAt": APPROVED_AT, "pdfSha256": digest} if state["hasApproval"] else None,
        })

    with TemporaryDirectory() as directory, httpx2.Client(transport=httpx2.MockTransport(upstream)) as client:
        engine = create_engine(URL.create("sqlite", database=str(Path(directory) / "app.db")))
        registry = SqlDrafts(engine)

        def now():
            return datetime.now(UTC)

        app = create_app(
            Drafts(registry, HttpOwnedOpportunities(client, JOB), now),
            StartApplication(SqlMigrations(engine)), SyntheticIdentity(), engine.dispose,
            approvals=Approvals(registry, HttpResumeReviews(client, RESUME), now),
        )
        with TestClient(app) as api:
            scenarios(api, state)


if __name__ == "__main__":
    main()
