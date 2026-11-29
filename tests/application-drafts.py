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

PATH = "/v1/applications"


def uid(value):
    return str(UUID(int=value))


def headers(subject, number):
    return {
        "Authorization": f"Bearer synthetic-{subject}",
        "Idempotency-Key": f"application-fixture-{number:03d}",
        "X-Correlation-ID": uid(number + 100),
    }


class SyntheticIdentity:
    def verify(self, token):
        claims = {
            "synthetic-owner": (1, 1),
            "synthetic-other": (1, 2),
            "synthetic-tenant": (2, 1),
        }
        if token not in claims:
            raise ValueError("unknown synthetic session")
        tenant, owner = claims[token]
        return Actor(
            account_id=UUID(int=owner),
            tenant_id=UUID(int=tenant),
            scopes=frozenset({"applications:read", "applications:write", "jobs:read"}),
        )


def accept(client, job_calls):
    first = {"opportunityVersionId": uid(20)}
    second = {"opportunityVersionId": uid(21)}
    created = client.post(PATH, headers=headers("owner", 1), json=first)
    assert created.status_code == 201, created.text
    item = created.json()
    location = f"{PATH}/{item['applicationId']}"
    assert created.headers["Location"] == location
    assert created.headers["X-Correlation-ID"] == uid(101)
    assert item["status"] == "draft"
    assert item["opportunityGroupId"] == uid(10)
    assert item["opportunityVersionId"] == uid(20)
    assert item["separateApplicationConfirmed"] is False
    fetched = client.get(location, headers=headers("owner", 2))
    assert fetched.status_code == 200 and fetched.json() == item
    forbidden_state = client.post(
        PATH, headers=headers("owner", 2), json={**first, "status": "submitted"}
    )
    assert forbidden_state.status_code == 422
    assert client.get(location, headers=headers("owner", 2)).json()["status"] == "draft"
    print("PASS BR-APP-002: owned version enters the lifecycle in draft.")

    replay = client.post(
        PATH, headers=headers("owner", 1), json={**first, "confirmSeparateApplication": False}
    )
    assert replay.status_code == 201 and replay.json() == item
    assert replay.headers["Location"] == location
    assert replay.headers["Idempotency-Replayed"] == "true"
    assert len(job_calls) == 1
    conflict = client.post(PATH, headers=headers("owner", 1), json=second)
    assert conflict.status_code == 409 and conflict.json()["code"] == "IDEMPOTENCY_KEY_REUSED"
    print("PASS BR-APP-001 and BR-APP-002: safe replay and key conflict.")

    duplicate = client.post(PATH, headers=headers("owner", 3), json=second)
    assert duplicate.status_code == 409, duplicate.text
    assert duplicate.json()["code"] == "ACTIVE_APPLICATION_EXISTS"
    separate = client.post(
        PATH, headers=headers("owner", 4), json={**second, "confirmSeparateApplication": True}
    )
    assert separate.status_code == 201, separate.text
    assert separate.headers["Location"] != location
    assert separate.json()["opportunityGroupId"] == item["opportunityGroupId"]
    assert separate.json()["opportunityVersionId"] == uid(21)
    assert separate.json()["separateApplicationConfirmed"] is True
    print("PASS BR-APP-001: another version requires explicit duplicate confirmation.")

    for subject in ("other", "tenant"):
        concealed = client.get(location, headers=headers(subject, 1))
        missing = client.get(f"{PATH}/{uid(1000)}", headers=headers(subject, 1))
        assert concealed.status_code == missing.status_code == 404
        assert concealed.json()["code"] == missing.json()["code"] == "NOT_FOUND"
        own_draft = client.post(PATH, headers=headers(subject, 1), json=first)
        assert own_draft.status_code == 201 and own_draft.headers["Location"] != location

    listing = client.get(PATH, headers=headers("owner", 6), params={"pageSize": 1})
    assert listing.status_code == 200, listing.text
    newest = separate.json()["applicationId"]
    assert listing.json() == {"items": [separate.json()], "page": {"nextCursor": newest}}
    older = client.get(PATH, headers=headers("owner", 7), params={"pageSize": 1, "cursor": newest})
    assert older.json() == {"items": [item], "page": {"nextCursor": None}}
    filtered = client.get(PATH, headers=headers("owner", 8), params={"opportunityVersionId": uid(20)})
    assert filtered.json() == {"items": [item], "page": {"nextCursor": None}}
    for subject in ("other", "tenant"):
        own_page = client.get(PATH, headers=headers(subject, 9))
        assert own_page.status_code == 200 and len(own_page.json()["items"]) == 1
        assert own_page.json()["items"][0]["applicationId"] not in {newest, item["applicationId"]}
        cursor = client.get(PATH, headers=headers(subject, 10), params={"cursor": newest})
        assert cursor.status_code == 400 and cursor.json()["code"] == "INVALID_APPLICATION_CURSOR"
    other_offer = client.get(
        PATH, headers=headers("owner", 11), params={"cursor": newest, "opportunityVersionId": uid(20)}
    )
    assert other_offer.status_code == 400
    assert client.get(PATH).status_code == 401
    print("PASS BR-APP-011 and BR-ACC-002: scoped ordering, cursor ownership and exact offer filtering.")

    for version in (22, 999):
        denied = client.post(PATH, headers=headers("owner", 5), json={"opportunityVersionId": uid(version)})
        assert denied.status_code == 404 and denied.json()["code"] == "NOT_FOUND"
        assert "unavailable to the synthetic owner" not in denied.text
    print("PASS BR-ACC-002: owners, tenants and offer provenance are enforced.")


def main():
    job_calls = []

    def jobs(request):
        job_calls.append(request.url.path)
        assert request.headers["Authorization"].startswith("Bearer synthetic-")
        UUID(request.headers["X-Correlation-ID"])
        version = request.url.path.rsplit("/", 1)[-1]
        if version not in {uid(20), uid(21)}:
            return httpx2.Response(404, json={"detail": "unavailable to the synthetic owner"})
        return httpx2.Response(200, json={"opportunityId": version, "groupId": uid(10)})

    with TemporaryDirectory() as directory, httpx2.Client(transport=httpx2.MockTransport(jobs)) as upstream:
        engine = create_engine(URL.create("sqlite", database=str(Path(directory) / "app.db")))
        drafts = Drafts(
            SqlDrafts(engine),
            HttpOwnedOpportunities(upstream, "https://jobs.example.invalid"),
            lambda: datetime.now(UTC),
        )
        app = create_app(
            drafts,
            StartApplication(SqlMigrations(engine)),
            SyntheticIdentity(),
            engine.dispose,
        )
        with TestClient(app) as client:
            assert client.get("/readyz").status_code == 200
            accept(client, job_calls)


if __name__ == "__main__":
    main()
