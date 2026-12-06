"""Loopback composition roots for the V1 black-box acceptance journey."""

import runpy
import socket
import sys
from datetime import UTC, datetime
from json import dumps, loads
from pathlib import Path
from secrets import token_urlsafe
from threading import Thread
from urllib.parse import urlsplit

import uvicorn


def now():
    return datetime.now(UTC)


class Environment:
    def __init__(self, role, config):
        self.role = role
        self.issuer = config["issuer"]
        self.services = config["services"]
        self.audience = config["audience"]
        self.resources = []
        for url in (self.issuer, *self.services.values()):
            parts = urlsplit(url)
            if parts.scheme != "http" or parts.hostname != "127.0.0.1" or not parts.port:
                raise ValueError("Journey HTTP dependencies must use isolated loopback ports")

    def oidc_settings(self):
        return dict(oidc_issuer=self.issuer, oidc_audience=self.audience,
                    oidc_jwks_url=self.issuer + "/jwks")

    def verifier(self, verifier):
        import jwt

        return verifier(jwt.PyJWKClient(self.issuer + "/jwks", timeout=5),
                        self.issuer, self.audience)

    def database(self):
        return "sqlite:///" + (Path.cwd() / (self.role + ".sqlite")).as_posix()

    def engine(self):
        from sqlalchemy import create_engine

        engine = create_engine(self.database(), hide_parameters=True)
        self.resources.append(engine.dispose)
        return engine

    def client(self, **kwargs):
        import httpx2

        client = httpx2.Client(timeout=10, trust_env=False, **kwargs)
        self.resources.append(client.close)
        return client

    def close(self):
        for release in reversed(self.resources):
            release()


def profile(env):
    from careeros_profile.adapters.http import Settings, create_app
    from careeros_profile.application.career_direction import (
        DirectionSuggestion, DirectionSuggestions, DirectionUnavailable,
    )
    from careeros_profile.application.use_cases.discovery_roles import RoleSuggestions

    class CareerDirectionFixture:
        def suggest(self, note):
            if note.text.startswith("Provider unavailable"):
                raise DirectionUnavailable
            return DirectionSuggestions(suggestions=(
                DirectionSuggestion(kind="objective", excerpt="Move into renewables"),
                DirectionSuggestion(kind="responsibility", excerpt="Led incident response"),
                DirectionSuggestion(kind="achievement", excerpt="Unsupported statement"),
            ))

        def suggest_roles(self, evidence, preferences):
            assert tuple(evidence) == ("Skill: Business analysis",)
            assert tuple(preferences) == ("Renewable energy",)
            return RoleSuggestions(roles=("Renewable Energy Analyst", "Project Coordinator"))

    interpreter = CareerDirectionFixture()
    return create_app(Settings(app_env="test", log_level="warning", database_url=env.database(),
                               **env.oidc_settings()), direction_interpreter=interpreter,
                      role_interpreter=interpreter)


def gateway(_env):
    fixture = runpy.run_path(str(Path(__file__).with_name("open-web-fixture.py")))
    return fixture["gateway"]()


def matching(env):
    from careeros_matching.adapters.http import Settings, create_app
    from careeros_matching.adapters.postgresql.migrations.runner import SqlMigrations
    from careeros_matching.adapters.postgresql.store import SqlRecommendationStore
    from careeros_matching.application.extraction import Candidate, GatewayExtraction, Provenance

    class Extractor:
        def extract(self, source, key, correlation_id):
            return GatewayExtraction(
                requirements=(Candidate(category="skill", description="Python", required=True,
                                        evidence=("Python required.",)),),
                provenance=Provenance(model_version="synthetic", prompt_version="journey-v1"),
            )

    engine = env.engine()
    return create_app(Settings(**env.oidc_settings()), extractor=Extractor(),
                      recommendation_store=SqlRecommendationStore(engine),
                      migration_runner=SqlMigrations(engine))


def job(env):
    import httpx2
    from careeros_job.adapters.http import JwtTokenVerifier, SigningKeyResolver, create_http_app
    from careeros_job.adapters.postgresql.discovery import SqlAlchemyDiscoveryRepository
    from careeros_job.adapters.postgresql.repository import Base, SqlAlchemyOpportunityRepository
    from careeros_job.adapters.sources.greenhouse import GreenhouseGateway, TransportResponse
    from careeros_job.adapters.sources.open_web import DiscoverySources, OpenWebGateway
    from careeros_job.application.discovery import (
        ReadDiscoveredVersions, RunDailyDiscovery, SourceDefinition, SynchronizeSearchSnapshot,
    )
    from careeros_job.application.manual_capture import CaptureManualOpportunity, QueryOpportunityCatalog
    from careeros_job.application.startup import MigrationState, StartService
    from careeros_job.bootstrap import SystemClock, Uuid4Factory

    class SqliteSchema:
        # Job migrations use PostgreSQL. Use the production repository metadata in this fixture.
        def apply_pending(self):
            Base.metadata.create_all(engine)
            return self.inspect()

        def inspect(self):
            from sqlalchemy import inspect

            expected = tuple(sorted(Base.metadata.tables.keys()))
            applied = tuple(sorted(inspect(engine).get_table_names()))
            return MigrationState(expected=expected, applied=applied)

    canonical = {
        "id": 101,
        "title": "Platform Engineer",
        "company_name": "Synthetic Labs",
        "content": "Python required. Maintain synthetic build systems.",
        "location": {"name": "Paris"},
        "absolute_url": "https://boards.greenhouse.io/synthetic/jobs/101",
        "updated_at": "2026-01-01T00:00:00Z",
    }
    gateway_url = urlsplit(env.services["gateway"])

    class ProviderTransport(httpx2.HTTPTransport):
        def handle_request(self, request):
            if request.method == "GET" and request.url.host == "boards-api.greenhouse.io":
                if request.url.path == "/v1/boards/synthetic/jobs/101":
                    return httpx2.Response(200, json=canonical)
            if (request.url.scheme == "http" and request.url.host == gateway_url.hostname
                    and request.url.port == gateway_url.port):
                return super().handle_request(request)
            raise AssertionError("Unexpected provider request in the synthetic journey")

    class GreenhouseBoard:
        def get(self, url, headers):
            if url != "https://boards-api.greenhouse.io/v1/boards/synthetic/jobs?content=true":
                raise AssertionError("Unexpected synthetic Greenhouse board")
            etag = '"synthetic-v1"'
            if headers.get("If-None-Match") == etag:
                return TransportResponse(status=304)
            return TransportResponse(status=200, headers={"etag": etag},
                                     body=dumps({"jobs": [canonical], "meta": {"total": 1}}).encode())

    engine = env.engine()
    discovery = SqlAlchemyDiscoveryRepository(engine)
    catalog = SqlAlchemyOpportunityRepository(engine)
    identifiers = Uuid4Factory()
    client = env.client(transport=ProviderTransport(trust_env=False))
    greenhouse = GreenhouseGateway(GreenhouseBoard(), {"synthetic": "synthetic"})
    web = OpenWebGateway(client, env.services["gateway"], "fixture-gateway")
    sources = DiscoverySources((
        SourceDefinition(source_type="ats_api", provider="greenhouse", source_id="synthetic",
                         employer="Synthetic Labs"),
    ), greenhouse, web)
    return create_http_app(
        StartService(SqliteSchema()),
        capture_manual=CaptureManualOpportunity(catalog, SystemClock(), identifiers),
        query_catalog=QueryOpportunityCatalog(catalog),
        read_discovered_versions=ReadDiscoveredVersions(discovery),
        token_verifier=JwtTokenVerifier(SigningKeyResolver(env.issuer + "/jwks"),
                                        env.issuer, env.audience),
        synchronize_search=SynchronizeSearchSnapshot(discovery),
        run_discovery=RunDailyDiscovery(discovery, sources, sources, identifiers),
        shutdown=env.close,
    )


def resume(env):
    from careeros_resume.adapters.documents import DocumentRenderer
    from careeros_resume.adapters.draft_sources import HttpDraftSources
    from careeros_resume.adapters.http import create_app
    from careeros_resume.adapters.oidc import OidcVerifier
    from careeros_resume.adapters.postgresql.migrations.runner import SqlMigrations
    from careeros_resume.adapters.postgresql.store import SqlVersions
    from careeros_resume.application.drafts import GenerateDraft
    from careeros_resume.application.exports import ResumeExports
    from careeros_resume.application.recommendations import RecommendationResumes
    from careeros_resume.application.versions import NotFound, RegistrationConflict, StartResume, Versions

    class Storage:
        def __init__(self):
            self.contents = {}

        def write(self, scope, artifact, content, fingerprint):
            record = content, fingerprint
            if self.contents.setdefault((scope, artifact.object_key), record) != record:
                raise RegistrationConflict

        def read(self, scope, artifact):
            try:
                return self.contents[scope, artifact.object_key][0]
            except KeyError:
                raise NotFound from None

    engine = env.engine()
    urls = env.services
    sources = HttpDraftSources(env.client(), urls["profile"], urls["job"], urls["matching"])
    drafts = GenerateDraft(sources)
    versions = Versions(SqlVersions(engine))
    exports = ResumeExports(drafts, versions, DocumentRenderer(), Storage())
    return create_app(versions, StartResume(SqlMigrations(engine)), env.verifier(OidcVerifier),
                      env.close, drafts=drafts, exports=exports,
                      recommended=RecommendationResumes(sources, drafts, exports, versions))


def ats(env):
    from careeros_ats.adapters.documents import DocumentText
    from careeros_ats.adapters.http import create_app
    from careeros_ats.adapters.matching import HttpRequirementEvidence
    from careeros_ats.adapters.oidc import OidcVerifier
    from careeros_ats.adapters.resume import HttpResumeArtifacts
    from careeros_ats.application.extraction import ExtractText
    from careeros_ats.application.relevance import AssessRelevance

    client = env.client()
    artifacts = HttpResumeArtifacts(client, env.services["resume"])
    evidence = HttpRequirementEvidence(client, env.services["matching"])
    return create_app(ExtractText(artifacts, DocumentText()), env.verifier(OidcVerifier),
                      env.close, relevance=AssessRelevance(evidence, artifacts))



def application(env):
    from careeros_application.adapters.http import create_app
    from careeros_application.adapters.jobs import HttpOwnedOpportunities
    from careeros_application.adapters.oidc import OidcVerifier
    from careeros_application.adapters.postgresql.migrations.runner import SqlMigrations
    from careeros_application.adapters.postgresql.store import SqlDrafts
    from careeros_application.adapters.resumes import HttpResumeReviews
    from careeros_application.application.approvals import Approvals
    from careeros_application.application.drafts import Drafts
    from careeros_application.application.startup import StartApplication
    from careeros_application.application.tracking import StatusTracking

    engine = env.engine()
    registry = SqlDrafts(engine)
    upstream = env.client()
    drafts = Drafts(registry, HttpOwnedOpportunities(upstream, env.services["job"]), now)
    approvals = Approvals(registry, HttpResumeReviews(upstream, env.services["resume"]), now)
    return create_app(drafts, StartApplication(SqlMigrations(engine)), env.verifier(OidcVerifier),
                      env.close, approvals=approvals, tracking=StatusTracking(registry, now))


def communication(env):
    from pydantic import SecretStr
    from careeros_communication.adapters.http import create_app
    from careeros_communication.adapters.in_app import InAppDelivery
    from careeros_communication.adapters.matching_events import HttpRecommendationEvents
    from careeros_communication.adapters.oidc import OidcVerifier
    from careeros_communication.adapters.postgresql.migrations.runner import SqlMigrations
    from careeros_communication.adapters.postgresql.store import SqlDrafts
    from careeros_communication.application.delivery import Deliveries
    from careeros_communication.application.drafts import Drafts
    from careeros_communication.application.notification_sync import RecommendationNotifications
    from careeros_communication.application.notifications import Notifications
    from careeros_communication.application.startup import StartCommunication
    from careeros_communication.application.telegram import TelegramLinks

    engine = env.engine()
    registry = SqlDrafts(engine)
    events = HttpRecommendationEvents(env.client(), env.services["matching"])
    return create_app(
        Drafts(registry, now), StartCommunication(SqlMigrations(engine)),
        env.verifier(OidcVerifier), env.close,
        deliveries=Deliveries(registry, InAppDelivery(), now),
        notifications=Notifications(registry, now),
        recommendation_notifications=RecommendationNotifications(registry, events, now),
        telegram_links=TelegramLinks(registry, now, SecretStr(token_urlsafe(32))),
    )


def analytics(env):
    from careeros_analytics.adapters.http import create_app
    from careeros_analytics.adapters.oidc import OidcVerifier
    from careeros_analytics.adapters.postgresql.migrations.runner import SqlMigrations
    from careeros_analytics.adapters.postgresql.store import SqlLifecycle
    from careeros_analytics.application.reporting import ReadFunnel
    from careeros_analytics.application.ingestion import IngestLifecycle
    from careeros_analytics.application.startup import StartAnalytics

    engine = env.engine()
    store = SqlLifecycle(engine)
    return create_app(IngestLifecycle(store), StartAnalytics(SqlMigrations(engine)),
                      env.verifier(OidcVerifier), env.close, reporting=ReadFunnel(store))


class FixtureServer(uvicorn.Server):
    async def startup(self, sockets=None):
        await super().startup(sockets)
        if self.started:
            print(f"fixture-port={sockets[0].getsockname()[1]}", flush=True)


factories = {factory.__name__: factory for factory in (
    profile, gateway, job, matching, resume, ats, application, communication, analytics,
)}
role = sys.argv[1]
environment = Environment(role, loads(sys.stdin.readline()))
app = factories[role](environment)
server = FixtureServer(uvicorn.Config(app, log_level="warning", access_log=False))


def stop_when_parent_closes():
    sys.stdin.read()
    server.should_exit = True


Thread(target=stop_when_parent_closes, daemon=True).start()
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 0))
    server.run(sockets=[listener])
