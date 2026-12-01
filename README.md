# CareerOS Acceptance Tests

Executable business acceptance and cross-service non-regression tests for CareerOS.

The business-rule source of truth lives in [`careeros-workspace/docs/business-rules`](https://github.com/FievezRomain/careeros-workspace/tree/main/docs/business-rules). This repository contains black-box scenarios that prove those rules through supported product boundaries. It never reads a service database directly.

## What this repository answers

- Which business rules have an executable scenario?
- Which scenario failed after a change?
- Can the complete V1 journey still be completed?
- Are rules being changed without corresponding acceptance coverage?

## Commands

When this repository is used as the `acceptance-tests` workspace submodule:

```powershell
npm test
npm run coverage:no-new-gaps
npm run coverage:full
```

`npm test` validates the harness and existing traceability. `npm run coverage:no-new-gaps` is the continuous merge gate: the initial uncovered-rule baseline can only shrink, so every newly introduced business rule must arrive with an acceptance scenario in this repository. `npm run coverage:full` is the V1 release gate: it fails until every active catalog rule has at least one executable scenario.

The workspace runs the no-new-gaps command against its canonical catalog and the exact `acceptance-tests` submodule revision. Adding a rule therefore requires updating this repository first, then updating the workspace submodule pointer.

For a standalone clone, set `CAREEROS_RULES_CATALOG` to the absolute path of the workspace catalog.

`npm run test:open-web` runs the V1-057 HTTP scenarios in the workspace. Install
the locked development environments in `services/ai-gateway` and `services/job-service`
first. The runner starts both apps on ephemeral loopback ports with synthetic
provider responses, synthetic identities and an isolated SQLite catalog.

`npm run test:matching` checks the matching HTTP contract against synthetic profiles
and opportunities. Install the locked development environment in `services/matching-service`.
`npm run test:extraction` verifies source-grounded extraction across the same HTTP
boundary using synthetic gateway replies and no live credentials.
`npm run test:recommendations` exercises projection delivery, score history and the
recommendation outbox through HTTP with synthetic identities and a disposable SQLite database.

`npm run test:job-match-ui` exercises the protected React routes for V1-026 with
synthetic service responses. Run `npm ci` in `apps/web` first.

`npm run test:resume-versions` exercises V1-027 through the resume HTTP API.
Install the locked development environment in `services/resume-service` first.

`npm run test:resume-drafts` exercises V1-028 through the resume HTTP API
with synthetic responses from the versioned profile and job APIs.

`npm run test:resume-exports` renders and downloads both final file formats,
then extracts their text through the V1-029 HTTP boundary.

`npm run test:recommendation-resume` exercises pinned generation, preview,
explicit approval and stale-profile detection for V1-059.

`npm run test:ats-extraction` exercises V1-030 through the ATS HTTP API with
synthetic final exports. Install the locked environment in `services/ats-service` first.

`npm run test:ats-structure` exercises the versioned V1-031 checks and score against
synthetic final exports via the same HTTP boundary.

`npm run test:ats-relevance` compares a synthetic final export with source-quoted
requirements for an exact recommendation offer version via the V1-032 HTTP API.

`npm run test:matching` and `npm run test:recommendations` exercise explicit minima
through both Matching entry points. `npm run test:ats-qualifications` checks the
severity and snapshot guards in the ATS report.

`npm run test:application-drafts` checks V1-034 through the Application HTTP API.
Install the locked development environment in `services/application-service` first.
The scenario exercises owned drafts, duplicate confirmation, replay and tenant isolation.

`npm run test:application-pipeline` uses the protected web routes with synthetic API responses to exercise the owned pipeline, exact package approval, manual status and auditable correction. Run `npm ci` in `apps/web` first.

`npm run test:application-approvals` checks explicit approval, exact Resume references, immutable receipts and tenant boundaries through the Application HTTP API.

`npm run test:application-tracking` checks manual status changes, corrections, explicit reopening and owned history pagination through the Application HTTP API.

`npm run test:message-drafts` checks owned message previews, immutable revisions, replay and tenant isolation through the Communication HTTP API. Install the locked environment in `services/communication-service` first.

`npm run test:notification-channel` exercises the owned recommendation relay, notification history, Telegram association, delivery claims, safe retries and recorded outcomes through the Communication API with a synthetic Matching outbox and a fixed clock.

`npm run test:notification-preferences` exercises notification preferences and planning through the Communication HTTP API with a fixed clock. It covers consent, opt-out, scoped grouping, quiet hours and the daily digest boundary.

`npm run test:message-delivery` checks version-bound approvals, confirmed in-app delivery, replay, failure receipts and inbox ownership through the Communication HTTP API.

`npm run test:application-follow-up` imports the workspace's V1-039 workflow into an isolated n8n container and exercises its authenticated webhook with synthetic downstream services. Run it from the workspace submodule on Linux with Docker available.

Run `npm run test:telegram-workflow` on Linux with Docker to import both
Telegram exports into n8n and verify private ingress, retry routing, result
reporting and private code delivery against loopback fixtures.

Run `npm run test:analytics-ingestion` after installing the locked Analytics
development environment. The scenarios exercise trusted lifecycle ingress,
data minimization, owner and tenant boundaries, corrections and durable
replay via the service's HTTP contract.

Run `npm run test:analytics-funnel` with the same Analytics environment
to exercise date boundaries, tenant isolation, first milestones, conversion
cohorts and out-of-order corrections through the reporting API.

Run `npm run test:analytics-dashboard` after installing the Web dependencies.
It exercises the protected dashboard, UTC period selection, observed counts
and cohorts, authorization denial and stale requests with synthetic data.

## Safety

Fixtures are fictitious. Real message and application delivery is disabled. Provider sandboxes require separate configuration and explicit approval.

## License

Apache-2.0.

## Run the V1 journey

From the workspace root, initialize the Acceptance and V1 service submodules
and install each service's locked Python environment.

```sh
git submodule update --init acceptance-tests services/identity-service services/profile-service services/job-service services/matching-service services/resume-service services/ats-service services/application-service services/communication-service services/analytics-service services/ai-gateway
for service in identity-service profile-service job-service matching-service resume-service ats-service application-service communication-service analytics-service ai-gateway; do
  uv sync --project "services/$service" --locked --all-groups
done
npm --prefix acceptance-tests run test:v1-journey
```

The runner uses Node.js 22 or newer and disposable loopback services. It creates
an RSA signing key and a synthetic account for each run, gives each persistence
adapter its own temporary SQLite database, and uses in-memory artifact storage.
The resume renderer and ATS parsers run on the generated PDF and DOCX.

The test passes identifiers and data returned by the service APIs across the
journey. It relays the search, matching and lifecycle contracts directly, using
synthetic providers and a simulated Telegram receipt. The dedicated workflow
tests exercise n8n follow-up and Telegram orchestration. The workspace runs
the V1 journey in the `v1-journey` CI job.
