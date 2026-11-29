from io import StringIO
import logging
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from uuid import UUID

from fastapi.testclient import TestClient
from sqlalchemy import URL, create_engine

from careeros_analytics.adapters.http import create_app
from careeros_analytics.adapters.postgresql.migrations.runner import SqlMigrations
from careeros_analytics.adapters.postgresql.store import SqlLifecycle
from careeros_analytics.application.ingestion import Actor, IngestLifecycle
from careeros_analytics.application.reporting import ReadFunnel
from careeros_analytics.application.startup import StartAnalytics

PATH = "/v1/internal/lifecycle-events/"
MATCH = "analytics:recommendations:ingest"
APPLICATION = "analytics:applications:ingest"
FUNNEL = "analytics:funnel:read"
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
            "other": {APPLICATION, FUNNEL},
            "tenant": {APPLICATION, FUNNEL},
            "reader": {FUNNEL},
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
        reporting=ReadFunnel(SqlLifecycle(db_engine)),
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


def report(client, start="2026-01-01", end="2026-02-01", actor="reader", expected=200):
    headers = {"X-Correlation-ID": CORRELATION}
    if actor is not None:
        headers["Authorization"] = "Bearer " + actor
    response = client.get("/v1/analytics/funnel", params={"from": start, "to": end}, headers=headers)
    assert response.status_code == expected, response.text
    assert response.headers["X-Correlation-ID"] == CORRELATION
    assert response.headers["Cache-Control"] == "no-store"
    assert SYNTHETIC_PRIVATE not in response.text
    result = response.json()
    if expected == 200:
        assert set(result) == {"period", "scope", "counts", "conversions"}
        assert result["period"] == {"from": start, "to": end}
        assert result["scope"] == "owned_lifecycle_observations"
        assert set(result["counts"]) == {"detected", "saved", "applied", "interviewed", "offered", "accepted"}
    else:
        assert response.headers["content-type"] == "application/problem+json"
    return result


def rate(result, source, target):
    match = next(
        item for item in result["conversions"]
        if item["fromStage"] == source and item["toStage"] == target
    )
    assert set(match) == {"fromStage", "toStage", "numerator", "denominator", "rate"}
    return match["numerator"], match["denominator"], match["rate"]


def at(event, timestamp):
    return {**event, "time": timestamp}


def cohorts(client):
    ratios = (("detected", "saved"), ("saved", "applied"), ("applied", "interviewed"),
              ("interviewed", "offered"), ("offered", "accepted"))
    empty = report(client)
    assert all(value is None for value in empty["counts"].values())
    assert all(rate(empty, source, target) == (None, None, None) for source, target in ratios)
    report(client, actor=None, expected=401)
    report(client, actor="matching", expected=403)
    report(client, actor="applications", expected=403)
    report(client, start="2026-01-00", expected=422)
    report(client, start="0", expected=422)
    report(client, start="2026-02-01", expected=422)
    report(client, start="2026-03-01", expected=422)

    detected = recommendation()
    deliver(client, at(detected, "2026-01-04T09:00:00Z"), "matching")
    deliver(client, at({**detected, "id": uid(120)}, "2026-02-03T09:00:00Z"), "matching")
    second = {**detected, "id": uid(121), "data": {
        **detected["data"], "recommendationId": uid(122), "futureMetadata": SYNTHETIC_PRIVATE,
    }}
    deliver(client, at(second, "2026-02-01T00:00:00Z"), "matching")
    fixtures = [
        (130, 51, 1, "ready_for_approval", "draft", "2026-01-03T09:00:00Z"),
        (131, 51, 2, "submitted", "ready_for_approval", "2026-01-05T09:00:00Z"),
        (132, 51, 3, "interview", "submitted", "2026-01-08T09:00:00Z"),
        (133, 51, 4, "offer", "interview", "2026-01-11T09:00:00Z"),
        (134, 51, 5, "archived", "offer", "2026-01-12T09:00:00Z"),
        (135, 51, 6, "draft", "archived", "2026-02-03T09:00:00Z"),
        (136, 51, 7, "ready_for_approval", "draft", "2026-02-04T09:00:00Z"),
        (137, 51, 8, "submitted", "ready_for_approval", "2026-02-05T09:00:00Z"),
        (138, 51, 9, "interview", "submitted", "2026-02-08T09:00:00Z"),
        (139, 52, 1, "submitted", "ready_for_approval", "2026-01-07T09:00:00Z"),
        (140, 52, 2, "offer", "submitted", "2026-01-20T09:00:00Z"),
        (141, 53, 1, "submitted", "ready_for_approval", "2026-01-09T09:00:00Z"),
        (142, 53, 2, "interview", "submitted", "2026-02-10T09:00:00Z"),
    ]
    for number, application, position, status, previous, timestamp in fixtures:
        event = transition(number, position, status, applicationId=uid(application),
                           phase=2 if application == 51 and position >= 6 else 1,
                           previousStatus=previous)
        deliver(client, at(event, timestamp), "applications")
    for number, actor, owner in ((150, "other", {"accountId": uid(6)}),
                                 (151, "tenant", {"tenantId": uid(8)})):
        event = transition(number, 1, "submitted", applicationId=uid(54), **owner)
        deliver(client, at(event, "2026-01-15T09:00:00Z"), actor)
        foreign = report(client, actor=actor)
        assert foreign["counts"] == {
            "detected": None, "saved": None, "applied": 1,
            "interviewed": 0, "offered": 0, "accepted": None,
        }

    january = report(client)
    assert january["counts"] == {
        "detected": 1, "saved": None, "applied": 3, "interviewed": 1, "offered": 2, "accepted": None,
    }
    assert rate(january, "applied", "interviewed") == (1, 3, 1 / 3)
    assert rate(january, "interviewed", "offered") == (1, 1, 1)
    assert rate(january, "detected", "saved") == (None, 1, None)
    assert rate(january, "saved", "applied") == (None, None, None)
    assert rate(january, "offered", "accepted") == (None, 2, None)
    for identifier in (uid(5), uid(7), uid(51), uid(130), uid(122)):
        assert identifier not in str(january)

    february = report(client, "2026-02-01", "2026-03-01")
    assert february["counts"] == {
        "detected": 1, "saved": None, "applied": 0, "interviewed": 1, "offered": 0, "accepted": None,
    }
    assert rate(february, "applied", "interviewed") == (0, 0, None)
    assert rate(february, "interviewed", "offered") == (0, 1, 0)
    print("PASS BR-ANA-001/002/003/004/006/007 and BR-ACC-002: owned cohorts, first milestones and unavailable inputs.")


def corrections(client):
    detection = at(recommendation(), "2026-01-02T09:00:00Z")
    deliver(client, detection, "matching")
    original = at(transition(161, 2, "interview"), "2026-01-10T12:00:00Z")
    superseding = at(transition(162, 3, "acknowledged", previousStatus="interview",
                               correctsTransitionId=original["id"]), "2026-02-10T12:00:00Z")
    submission = at(transition(160, 1, "submitted", previousStatus="ready_for_approval"),
                    "2026-01-03T12:00:00Z")
    deliver(client, superseding, "applications")
    deliver(client, submission, "applications")
    partial = report(client)
    assert partial["counts"]["detected"] == 1
    assert all(partial["counts"][stage] is None for stage in ("applied", "interviewed", "offered"))
    assert rate(partial, "applied", "interviewed") == (None, None, None)
    deliver(client, original, "applications")
    adjusted = report(client)
    assert adjusted["counts"]["applied"] == 1 and adjusted["counts"]["interviewed"] == 0
    assert rate(adjusted, "applied", "interviewed") == (0, 1, 0)
    assert deliver(client, original, "applications").headers["Idempotency-Replayed"] == "true"

    restored = at(transition(163, 4, "interview", previousStatus="acknowledged",
                             correctsTransitionId=superseding["id"]), "2026-03-10T12:00:00Z")
    deliver(client, restored, "applications")
    assert report(client)["counts"]["interviewed"] == 1
    assert rate(report(client), "applied", "interviewed") == (1, 1, 1)
    assert report(client, "2026-03-01", "2026-04-01")["counts"]["interviewed"] == 0
    assert deliver(client, superseding, "applications").headers["Idempotency-Replayed"] == "true"
    print("PASS BR-ANA-002/004/005: late correction chains recalculate the original reporting period.")


def run_funnel():
    with TemporaryDirectory() as directory:
        for check in (cohorts, corrections):
            db = URL.create("sqlite", database=str(Path(directory) / f"{check.__name__}.db"))
            with open_client(db) as client:
                check(client)


if __name__ == "__main__":
    if sys.argv[1:] == ["funnel"]:
        run_funnel()
    else:
        main()
