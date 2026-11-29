from io import StringIO
import logging
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

from fastapi.testclient import TestClient
from sqlalchemy import URL, create_engine

from careeros_analytics.adapters.http import create_app
from careeros_analytics.adapters.postgresql.migrations.runner import SqlMigrations
from careeros_analytics.adapters.postgresql.store import SqlLifecycle
from careeros_analytics.application.ingestion import Actor, IngestLifecycle
from careeros_analytics.application.startup import StartAnalytics

PATH = "/v1/internal/lifecycle-events/"
MATCH = "analytics:recommendations:ingest"
APPLICATION = "analytics:applications:ingest"
CORRELATION = str(UUID(int=90))
SYNTHETIC_PRIVATE = "Synthetic private application text"


def uid(number):
    return str(UUID(int=number))


class Identity:
    def verify(self, token):
        if token not in {"matching", "applications", "other", "tenant", "reader"}:
            raise ValueError("Unrecognized fixture actor")
        account = 6 if token == "other" else 5
        tenant = 8 if token == "tenant" else 7
        scopes = {
            "matching": {MATCH},
            "applications": {APPLICATION},
            "other": {APPLICATION},
            "tenant": {APPLICATION},
            "reader": set(),
        }
        return Actor(account_id=UUID(int=account), tenant_id=UUID(int=tenant), scopes=scopes[token])


def common(number, service, event_type, data):
    return {
        "specversion": "1.0",
        "id": uid(number),
        "source": "urn:careeros:" + service + "-service",
        "type": "com.careeros." + event_type + ".v1",
        "datacontenttype": "application/json",
        "correlationid": CORRELATION,
        "time": "2026-11-29T16:00:00Z",
        "data": {"accountId": uid(5), "tenantId": uid(7), **data},
    }


def recommendation():
    return common(20, "matching", "recommendation.created", {
        "recommendationId": uid(21), "opportunityVersionId": uid(22),
        "profileSnapshotId": uid(23), "criteriaVersionId": uid(24),
    })


def transition(number, position, status, **extra):
    return common(number, "application", "application.status-recorded", {
        "applicationId": uid(51), "position": position, "phase": 1,
        "previousStatus": "submitted", "status": status, **extra,
    })


def deliver(client, event, actor=None, expected=204, *, path_id=None):
    headers = {"X-Correlation-ID": CORRELATION, "Content-Type": "application/cloudevents+json"}
    if actor is not None:
        headers["Authorization"] = "Bearer " + actor
    response = client.put(PATH + (path_id or event["id"]), headers=headers, json=event)
    assert response.status_code == expected, response.text
    assert response.headers["X-Correlation-ID"] == CORRELATION
    assert response.headers["Cache-Control"] == "no-store"
    if expected == 204:
        assert response.content == b""
    else:
        assert response.headers["content-type"] == "application/problem+json"
        assert SYNTHETIC_PRIVATE not in response.text
    return response


def private_projections(client):
    match = recommendation()
    deliver(client, match, expected=401)
    deliver(client, match, "reader", 403)
    deliver(client, match, "applications", 403)
    assert "Idempotency-Replayed" not in deliver(client, match, "matching").headers
    extended = {**match, "data": {
        **match["data"],
        "profileSnapshotId": uid(39),
        "criteriaVersionId": uid(40),
        "futureMetadata": SYNTHETIC_PRIVATE,
    }}
    assert deliver(client, extended, "matching").headers["Idempotency-Replayed"] == "true"
    deliver(client, {**match, "time": 1780000000}, "matching", 422)
    deliver(client, {**match, "type": "com.careeros.recommendation.created.v2"}, "matching", 422)
    deliver(client, {**match, "source": "urn:careeros:application-service"}, "matching", 422)
    deliver(client, match, "matching", 422, path_id=uid(99))

    application = transition(31, 1, "interview")
    for actor in ("other", "tenant", "matching"):
        denied = deliver(client, application, actor, 403)
        assert denied.json()["code"] == "FORBIDDEN"
    raw = {**application, "data": {**application["data"], "note": SYNTHETIC_PRIVATE}}
    deliver(client, raw, "applications", 422)
    assert "Idempotency-Replayed" not in deliver(client, application, "applications").headers
    for actor in ("other", "tenant"):
        deliver(client, application, actor, 403)
    print("PASS BR-ANA-006 / BR-ACC-002: minimized owned projections and redacted responses.")


def out_of_order(client):
    original = transition(61, 1, "interview", applicationId=uid(52))
    correction = transition(
        62, 2, "acknowledged", applicationId=uid(52), correctsTransitionId=original["id"],
    )
    deliver(client, {**correction, "data": {**correction["data"], "correctsTransitionId": correction["id"]}},
            "applications", 422)
    assert "Idempotency-Replayed" not in deliver(client, correction, "applications").headers
    assert "Idempotency-Replayed" not in deliver(client, original, "applications").headers
    for event in (original, correction):
        assert deliver(client, event, "applications").headers["Idempotency-Replayed"] == "true"

    changed = {**original, "data": {**original["data"], "status": "offer"}}
    assert deliver(client, changed, "applications", 409).json()["code"] == "LIFECYCLE_EVENT_CONFLICT"
    competing_event = {**original, "id": uid(63)}
    deliver(client, competing_event, "applications", 409)
    independent_event = {**competing_event, "data": {**original["data"], "applicationId": uid(53)}}
    deliver(client, independent_event, "applications")
    return original, correction


def open_client(db):
    db_engine = create_engine(db, hide_parameters=True)
    app = create_app(
        IngestLifecycle(SqlLifecycle(db_engine)),
        StartAnalytics(SqlMigrations(db_engine)),
        Identity(),
        db_engine.dispose,
    )
    return TestClient(app)


def main():
    logs = StringIO()
    handler = logging.StreamHandler(logs)
    logger = logging.getLogger("careeros.analytics")
    logger.setLevel(logging.INFO)
    logger.addHandler(handler)
    with TemporaryDirectory() as directory:
        db = URL.create("sqlite", database=str(Path(directory) / "analytics.db"))
        with open_client(db) as client:
            assert client.get("/readyz").status_code == 200
            private_projections(client)
            original, correction = out_of_order(client)
        with open_client(db) as restarted:
            for event in (original, correction):
                assert deliver(restarted, event, "applications").headers["Idempotency-Replayed"] == "true"
    assert CORRELATION in logs.getvalue()
    assert SYNTHETIC_PRIVATE not in logs.getvalue()
    assert uid(52) not in logs.getvalue()
    print("PASS BR-ANA-008: out-of-order correction, durable replay and sequence conflict.")


if __name__ == "__main__":
    main()
