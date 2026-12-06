import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

import { startJourneyStack } from '../scripts/v1-journey-stack.mjs';

const scopes = [
  'profile:read', 'profile:write', 'jobs:read', 'jobs:write',
  'matching:recommendations:read', 'matching:recommendations:write', 'matching:recommendations:deliver',
  'resume:drafts:generate', 'resume:versions:read', 'resume:versions:write', 'resume:versions:approve',
  'ats:extractions:read', 'applications:read', 'applications:write', 'applications:approve',
  'messages:drafts:read', 'messages:drafts:write', 'messages:drafts:approve', 'messages:drafts:deliver',
  'notifications:history:read', 'notifications:telegram:read', 'notifications:telegram:write',
  'notifications:preferences:read', 'notifications:preferences:write',
  'notifications:delivery:read', 'notifications:delivery:write', 'notifications:recommendations:sync',
  'analytics:funnel:read',
];

function api(services, token) {
  return async (service, path, {
    method = 'GET', body, key = randomUUID(), status = 200,
    format = 'json', contentType = 'application/json',
  } = {}) => {
    const headers = { 'X-Correlation-ID': randomUUID(), 'Idempotency-Key': key };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = contentType;
    const response = await fetch(new URL(path, services[service]), {
      method, headers, signal: AbortSignal.timeout(20_000), redirect: 'error',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status !== status) {
      assert.fail(method + ' ' + service + path + ' expected ' + status +
        ', got ' + response.status + ': ' + (await response.text()).slice(0, 1000));
    }
    const data = status === 204 ? undefined : format === 'bytes'
      ? Buffer.from(await response.arrayBuffer()) : await response.json();
    return { data, headers: response.headers };
  };
}

function post(body, status = 200, key = randomUUID()) {
  return { method: 'POST', body, status, key };
}

const profileItems = '/v1/profile/items';
const searchCriteria = '/v1/profile/search-criteria';
const recommendations = '/v1/recommendations';
const notificationSync = '/v1/internal/recommendation-notifications/sync';

test('V1-044: a signed-in owner completes the V1 journey across the service APIs', { timeout: 480_000 }, async t => {
  const { issue, services } = await startJourneyStack(t);
  t.diagnostic('V1 service fixture ready');
  const accountId = randomUUID();
  const tenantId = randomUUID();
  const owner = api(services, issue(accountId, tenantId, scopes));
  const otherAccount = api(services, issue(randomUUID(), tenantId, scopes));
  const otherTenant = api(services, issue(accountId, randomUUID(), scopes));
  const anonymous = api(services);
  const readOnly = api(services, issue(accountId, tenantId, ['profile:read', 'resume:versions:read']));
  const automation = api(services, issue(randomUUID(), tenantId, ['discovery:write', 'discovery:run']));
  const bot = api(services, issue(randomUUID(), tenantId, ['notifications:telegram:bot']));

  async function stage(name, execute) {
    try {
      const result = await execute();
      t.diagnostic(name);
      return result;
    } catch (error) {
      throw new Error(name + ': ' + error.message, { cause: error });
    }
  }

  const { fact, snapshot, criteria } = await stage('verified profile and active criteria', async () => {
    await anonymous('profile', profileItems, { status: 401 });
    const skill = { kind: 'skill', name: 'Python', level: 'advanced',
      provenance: { origin: 'resumeImport', sourceId: 'synthetic-resume' } };
    await readOnly('profile', profileItems, post(skill, 403));
    const { data: fact } = await owner('profile', profileItems, post(skill, 201));
    assert.equal(fact.validationStatus, 'unconfirmed');
    await owner('profile', profileItems + '/' + fact.itemId + '/confirmation', {
      method: 'PUT',
    });
    await owner('profile', profileItems, post({
      kind: 'skill', name: 'Synthetic unverified marker', level: 'expert',
      provenance: { origin: 'resumeImport', sourceId: 'synthetic-resume' },
    }, 201));
    const { data: snapshot } = await owner('profile', '/v1/profile/snapshots', post(undefined, 201));
    assert.equal(snapshot.items.find(item => item.itemId === fact.itemId).validationStatus, 'userConfirmed');
    await otherTenant('profile', '/v1/profile/snapshots/' + snapshot.snapshotId, { status: 404 });

    const { data: active } = await owner('profile', searchCriteria, {
      method: 'PUT', body: {
        targetRoles: ['Platform Engineer'], locations: ['Paris'], remotePolicy: 'any',
        contractTypes: ['CDI'], exclusions: [], minimumScore: 70,
        schedule: { timezone: 'UTC', windowStart: '08:00', windowEnd: '10:00' },
      },
    });
    assert.equal(active.state, 'active');
    const { data: paused } = await owner('profile', searchCriteria + '/pause', post(undefined));
    assert.equal(paused.state, 'paused');
    const { data: criteria } = await owner('profile', searchCriteria + '/resume', post(undefined));
    assert.equal(criteria.state, 'active');
    assert.equal(criteria.searchSignature.signatureId, active.searchSignature.signatureId);
    return { fact, snapshot, criteria };
  });

  await stage('BR-PRO-011 owned profile export', async () => {
    const exportPath = '/v1/profile/export';
    const skill = name => ({ kind: 'skill', name });
    await anonymous('profile', exportPath, { status: 401 });
    await automation('profile', exportPath, { status: 403 });

    const { data: foreignFact } = await otherAccount('profile', profileItems, post(skill('Other account fixture'), 201));
    const { data: foreignTenantFact } = await otherTenant('profile', profileItems, post(skill('Other tenant fixture'), 201));

    const { data: exported, headers } = await readOnly('profile', exportPath);
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.equal(headers.get('content-disposition'), 'attachment; filename="careeros-profile.json"');
    assert.deepEqual(Object.keys(exported).sort(), ['items', 'searchCriteriaVersions', 'snapshots']);
    assert.deepEqual(exported.items, (await owner('profile', profileItems)).data.items);
    assert.deepEqual(exported.snapshots, [snapshot]);
    assert.deepEqual(exported.searchCriteriaVersions.map(version => version.version), [1, 2, 3]);
    assert.deepEqual(exported.searchCriteriaVersions.map(version => version.state), ['active', 'paused', 'active']);
    const { searchSignature, ...criteriaWithoutSignature } = criteria;
    assert.ok(searchSignature.signatureId);
    assert.deepEqual(exported.searchCriteriaVersions.at(-1), criteriaWithoutSignature);
    for (const [foreign, ownFact] of [[otherAccount, foreignFact], [otherTenant, foreignTenantFact]]) {
      const { data } = await foreign('profile', exportPath);
      assert.deepEqual(data, { items: [ownFact], snapshots: [], searchCriteriaVersions: [] });
    }
  });

  await stage('BR-PRO-015 private career direction and explicit confirmation', async () => {
    const candidate = api(services, issue(randomUUID(), tenantId, scopes));
    const path = searchCriteria + '/direction-suggestions';
    const text = 'Move into renewables. Led incident response.';
    const directions = { targetRoles: [], locations: ['Paris'], remotePolicy: 'any',
      contractTypes: ['CDI'], exclusions: [], minimumScore: 70 };
    await anonymous('profile', path, post({ text }, 401));
    await readOnly('profile', path, post({ text }, 403));
    const { data: result, headers } = await candidate('profile', path, post({ text }));
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.deepEqual(result.suggestions, [
      { kind: 'objective', excerpt: 'Move into renewables' },
      { kind: 'responsibility', excerpt: 'Led incident response' },
    ]);
    await candidate('profile', searchCriteria, { status: 404 });
    const editedFact = { ...result.suggestions[1], label: 'Incident response leadership' };
    await candidate('profile', searchCriteria, { method: 'PUT', status: 422, body: {
      ...directions, careerDirection: {
        text, confirmedEvidence: [{ ...result.suggestions[0], label: 'Renewables objective' }],
      },
    } });
    const stored = await candidate('profile', searchCriteria, { method: 'PUT', body: {
      ...directions, careerDirection: { text, confirmedEvidence: [editedFact] },
    } });
    assert.deepEqual(stored.data.criteria.careerDirection.confirmedEvidence, [editedFact]);
    assert.ok(!JSON.stringify(stored.data.searchSignature).includes('incident response'));
    const unavailableText = 'Provider unavailable for this private note.';
    await candidate('profile', path, post({ text: unavailableText }, 503));
    const savedWithoutAi = await candidate('profile', searchCriteria, { method: 'PUT', body: {
      ...directions, careerDirection: { text: unavailableText },
    } });
    assert.deepEqual(savedWithoutAi.data.criteria.careerDirection, {
      text: unavailableText, preferences: [], confirmedEvidence: [],
    });
    const cleared = await candidate('profile', searchCriteria, { method: 'PUT', body: directions });
    assert.ok(!('careerDirection' in cleared.data.criteria));
  });

  await stage('BR-PRO-016 confirmed evidence and owner-approved discovery terms', async () => {
    const candidate = api(services, issue(randomUUID(), tenantId, scopes));
    const route = searchCriteria + '/role-suggestions';
    const options = { method: 'PUT', body: {
      targetRoles: [], locations: ['Paris'], remotePolicy: 'any', contractTypes: ['CDI'],
      exclusions: [], minimumScore: 70, careerDirection: {
        text: 'Work in renewable energy. A private marker.',
        preferences: [{ kind: 'objective', excerpt: 'renewable energy', label: 'Renewable energy' }],
      },
    } };
    assert.deepEqual((await candidate('profile', route, post(undefined))).data, { roles: [] });
    await candidate('profile', profileItems, post({kind: 'skill', name: 'Business analysis'}, 201));
    await candidate('profile', profileItems, post({
      kind: 'skill', name: 'Unconfirmed marker',
      provenance: { origin: 'resumeImport', sourceId: 'fixture-origin' },
    }, 201));
    const initial = await candidate('profile', searchCriteria, options);
    assert.deepEqual(initial.data.searchSignature.targetRoles, []);
    const { data: suggestions } = await candidate('profile', route, post(undefined));
    assert.deepEqual(suggestions.roles, ['Renewable Energy Analyst', 'Project Coordinator']);
    const { body } = options;
    const approved = await candidate('profile', searchCriteria, {
      method: 'PUT', body: { ...body, directionRoleFamilies: [suggestions.roles[0]] },
    });
    assert.deepEqual(approved.data.searchSignature.targetRoles, ['renewable energy analyst']);
    assert.doesNotMatch(JSON.stringify(approved.data.searchSignature), /private marker|analysis|coordinator/i);
  });

  await stage('BR-PRO-012 resumable Profile match events', async () => {
    const path = '/v1/internal/profile/match-events';
    const scope = 'profile:match-events:read';
    const projector = api(services, issue(accountId, tenantId, [scope]));
    await anonymous('profile', path, { status: 401 });
    await owner('profile', path, { status: 403 });
    await projector('profile', path + '?after=-1', { status: 422 });

    const { data: firstPage, headers } = await projector('profile', path + '?limit=1');
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.equal(firstPage.items.length, 1);
    assert.equal(firstPage.items[0].position, 1);
    assert.equal(firstPage.nextAfter, 1);
    assert.deepEqual((await projector('profile', path + '?limit=1')).data, firstPage);
    const { data: rest } = await projector('profile', path + '?after=' + firstPage.nextAfter);
    assert.equal(rest.nextAfter, null);
    const events = [...firstPage.items, ...rest.items];
    assert.deepEqual(events.map(item => item.position), events.map((_, index) => index + 1));
    assert.equal(new Set(events.map(item => item.event.eventId)).size, events.length);
    for (const { event } of events) {
      assert.equal(event.accountId, accountId);
      assert.equal(event.tenantId, tenantId);
      assert.equal(event.eventType, 'profile.match-relevant-change.v1');
    }
    assert.ok(events.some(({ event }) => event.criteriaVersionId === criteria.criteriaVersionId));

    const checkpoint = events.at(-1).position;
    assert.deepEqual((await projector('profile', path + '?after=' + checkpoint)).data,
      { items: [], nextAfter: null });
    await owner('profile', profileItems, post({ kind: 'skill', name: 'Synthetic projectable skill' }, 201));
    const { data: resumed } = await projector('profile', path + '?after=' + checkpoint);
    assert.deepEqual(resumed.items.map(item => item.position), [checkpoint + 1]);
    assert.deepEqual(resumed.items[0].event.changedFields, ['skills']);

    const isolatedTenant = randomUUID();
    const tenantWriter = api(services, issue(accountId, isolatedTenant, ['profile:write']));
    const tenantProjector = api(services, issue(accountId, isolatedTenant, [scope]));
    await tenantWriter('profile', profileItems, post({ kind: 'skill', name: 'Synthetic isolated skill' }, 201));
    const { data: isolated } = await tenantProjector('profile', path);
    assert.equal(isolated.items.length, 1);
    assert.equal(isolated.items[0].position, 1);
    assert.equal(isolated.items[0].event.tenantId, isolatedTenant);
    assert.notEqual(isolated.items[0].event.eventId, resumed.items[0].event.eventId);
  });

  const { job, discoveryEvent } = await stage('BR-JOB-008 resumable Job discovery events', async () => {
    const path = '/v1/internal/job/match-events';
    const scope = 'jobs:match-events:read';
    const projector = api(services, issue(accountId, tenantId, [scope]));
    await anonymous('job', path, { status: 401 });
    await owner('job', path, { status: 403 });
    await projector('job', path + '?after=-1', { status: 422 });
    await projector('job', path + '?limit=101', { status: 422 });
    assert.deepEqual((await projector('job', path)).data, { items: [], nextAfter: null });

    const manualPayload = {
      title: '  Release Engineer ', employer: ' Synthetic Studio ',
      description: 'Maintain synthetic deployment tools.', rawSource: 'Synthetic advert copied for review.',
      sourceReference: 'https://jobs.example.invalid/release-engineer',
    };
    const captureKey = randomUUID();
    const { data: manual } = await owner('job', '/v1/jobs/manual', post(manualPayload, 201, captureKey));
    assert.equal(manual.title, 'Release Engineer');
    const { data: repeated } = await owner('job', '/v1/jobs/manual', post(manualPayload, 200, captureKey));
    assert.equal(repeated.opportunityId, manual.opportunityId);

    const foreignTenantId = randomUUID();
    const searchEvent = {
      eventId: randomUUID(), eventType: 'profile.match-relevant-change.v1', schemaVersion: '1.0',
      occurredAt: new Date().toISOString(), correlationId: randomUUID(), idempotencyKey: randomUUID(),
      accountId, tenantId, changedFields: ['searchSignature'], criteriaVersionId: criteria.criteriaVersionId,
      state: criteria.state, schedule: criteria.schedule, searchSignature: criteria.searchSignature,
    };
    const syncPath = '/v1/internal/discovery/search-snapshots';
    await automation('job', syncPath, post(searchEvent));
    const foreignAutomation = api(services, issue(randomUUID(), foreignTenantId, ['discovery:write']));
    await foreignAutomation('job', syncPath, post({
      ...searchEvent, eventId: randomUUID(), idempotencyKey: randomUUID(), tenantId: foreignTenantId,
    }));
    const run = (day, key) => automation('job', '/v1/internal/discovery/runs', post({
      scheduledAt: '2026-01-0' + day + 'T08:30:00Z',
    }, 200, key));
    const runKey = randomUUID();
    assert.equal((await run(1, runKey)).data.created, 6);
    const { data: firstPage, headers } = await projector('job', path + '?limit=1');
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.equal(firstPage.nextAfter, 1);
    assert.deepEqual(firstPage.items.map(item => item.position), [1]);
    const { data: rest } = await projector('job', path + '?after=' + firstPage.nextAfter);
    assert.deepEqual(rest.items.map(item => item.position), [2, 3]);
    assert.equal(rest.nextAfter, null);
    const events = [...firstPage.items, ...rest.items].map(item => item.event);
    assert.equal(new Set(events.map(event => event.eventId)).size, 3);
    for (const event of events) {
      assert.equal(event.eventType, 'job.opportunity-version-discovered.v1');
      assert.equal(event.accountId, accountId);
      assert.equal(event.tenantId, tenantId);
      assert.equal(event.criteriaVersionId, criteria.criteriaVersionId);
      assert.equal(event.opportunityVersion, 1);
      assert.notEqual(event.opportunityId, manual.opportunityId);
      assert.ok(!Object.hasOwn(event, 'rawSource'));
    }

    const foreignProjector = api(services, issue(accountId, foreignTenantId, [scope]));
    const { data: foreign } = await foreignProjector('job', path);
    assert.deepEqual(foreign.items.map(item => item.position), [1, 2, 3]);
    assert.ok(foreign.items.every(({ event }) => event.tenantId === foreignTenantId &&
      event.accountId === accountId && events.every(owned => owned.eventId !== event.eventId)));
    const unrelatedProjector = api(services, issue(randomUUID(), tenantId, [scope]));
    assert.deepEqual((await unrelatedProjector('job', path)).data, { items: [], nextAfter: null });

    assert.equal((await run(1, runKey)).data.replayed, true);
    assert.equal((await run(2, randomUUID())).data.created, 0);
    assert.deepEqual((await projector('job', path + '?limit=1')).data, firstPage);
    assert.deepEqual((await projector('job', path + '?after=3')).data, { items: [], nextAfter: null });
    const { data: catalog } = await owner('job', '/v1/jobs');
    assert.equal(catalog.items.length, 4);
    const full = catalog.items.find(item => item.source.reference ===
      'https://boards.greenhouse.io/synthetic/jobs/101');
    assert.equal(full.sourceAccess, 'full_text');
    assert.equal(full.resumeEligible, true);
    const unresolved = catalog.items.find(item => item.source.reference ===
      'https://www.linkedin.com/jobs/view/123456');
    assert.equal(unresolved.sourceAccess, 'external_to_verify');
    assert.equal(unresolved.description, null);
    assert.equal(unresolved.resumeEligible, false);
    await otherAccount('job', '/v1/jobs/' + full.opportunityId, { status: 404 });
    const discoveryEvent = events.find(event => event.opportunityId === full.opportunityId);
    assert.ok(discoveryEvent);
    return { job: full, discoveryEvent };
  });

  await stage('BR-PRO-013 structured discovery with empty role hints', async () => {
    const newAccount = randomUUID();
    const newcomer = api(services, issue(newAccount, tenantId, scopes));
    const { data: search } = await newcomer('profile', searchCriteria, {
      method: 'PUT', body: {
        targetRoles: [], locations: ['Paris'], remotePolicy: 'any',
        contractTypes: ['CDI'], exclusions: [], minimumScore: 70,
        schedule: { timezone: 'UTC', windowStart: '08:00', windowEnd: '10:00' },
      },
    });
    assert.deepEqual(search.criteria.targetRoles, []);
    assert.deepEqual(search.searchSignature.targetRoles, []);
    await automation('job', '/v1/internal/discovery/search-snapshots', post({
      eventId: randomUUID(), eventType: 'profile.match-relevant-change.v1', schemaVersion: '1.0',
      occurredAt: new Date().toISOString(), correlationId: randomUUID(), idempotencyKey: randomUUID(),
      accountId: newAccount, tenantId, changedFields: ['searchSignature'],
      criteriaVersionId: search.criteriaVersionId, state: search.state,
      schedule: search.schedule, searchSignature: search.searchSignature,
    }));
    await automation('job', '/v1/internal/discovery/runs', post({ scheduledAt: '2026-01-03T08:30:00Z' }));
    const { data: found } = await newcomer('job', '/v1/jobs');
    assert.ok(found.items.some(offer => offer.source.kind === 'greenhouse'));
    assert.ok(found.items.every(offer => offer.source.kind === 'greenhouse'));
  });

  await stage('BR-PRO-014 owned hybrid cadence outside the retrieval signature', async () => {
    const cadenceOwner = api(services, issue(randomUUID(), tenantId, scopes));
    const hybridCadence = { unit: 'onsite_days_per_month', days: 6, strength: 'preferred' };
    const input = {
      targetRoles: [], locations: ['Paris'], remotePolicy: 'hybrid',
      contractTypes: ['CDI'], exclusions: [], minimumScore: 70, hybridCadence,
    };
    const { data: saved } = await cadenceOwner('profile', searchCriteria, { method: 'PUT', body: input });
    assert.deepEqual(saved.criteria.hybridCadence, hybridCadence);
    assert.equal(Object.hasOwn(saved.searchSignature, 'hybridCadence'), false);
    await cadenceOwner('profile', searchCriteria, { method: 'PUT', body: { ...input, remotePolicy: 'onsite' }, status: 422 });
    const { data: unchanged } = await cadenceOwner('profile', searchCriteria);
    assert.equal(unchanged.criteriaVersionId, saved.criteriaVersionId);
  });

  const { pins, recommendationEvent } = await stage('owned recommendation and exactly one notification', async () => {
    const { data: challenge } = await bot('communication', '/v1/internal/telegram-link-challenges',
      post({ updateId: 1, chatId: 8901234, senderId: 8901234, chatType: 'private' }, 201));
    const { data: link } = await owner('communication', '/v1/telegram-link/confirm',
      post({ code: challenge.code, confirmed: true }));
    assert.equal(link.linked, true);
    const preferencePath = '/v1/notification-preferences';
    const { data: preferences } = await owner('communication', preferencePath);
    assert.equal(preferences.settings.channels.telegram, false);
    await owner('communication', preferencePath, { method: 'PUT', body: {
      expectedRevision: preferences.revision, confirmTelegramOptIn: true,
      settings: { ...preferences.settings, channels: { inApp: true, telegram: true } },
    } });

    const updates = '/v1/internal/recommendation-updates';
    const occurredAt = new Date().toISOString();
    const confirmed = snapshot.items.find(item => item.itemId === fact.itemId);
    const levels = { beginner: 1, intermediate: 3, advanced: 4, expert: 5 };
    await owner('matching', updates, post({
      kind: 'profile', eventId: randomUUID(), occurredAt, revision: 1, contactOnly: false,
      profile: { accountId, tenantId, snapshotId: snapshot.snapshotId, confirmedFacts: [{
        factId: confirmed.itemId, key: confirmed.name, level: levels[confirmed.level],
      }] },
      criteria: { criteriaVersionId: criteria.criteriaVersionId, threshold: criteria.criteria.minimumScore },
    }));
    const offerProjection = {
      kind: 'opportunity', eventId: discoveryEvent.eventId, occurredAt: discoveryEvent.occurredAt,
      revision: discoveryEvent.opportunityVersion,
      job: { groupId: job.groupId, title: job.title, status: 'active', opportunity: {
        accountId, tenantId, versionId: job.opportunityId, sourceAccess: job.sourceAccess,
        requirements: [{
          requirementId: randomUUID(), key: 'Python', minimumLevel: 4, mandatory: true,
          hardEligibility: true, statement: 'Python required.',
        }],
      } },
      source: { jobText: job.description, sourceLanguage: 'en' },
    };
    assert.equal((await owner('matching', updates, post(offerProjection))).data.emitted, 1);
    assert.equal((await owner('matching', updates, post(offerProjection))).data.outcome, 'duplicate');
    const { data: list } = await owner('matching', recommendations);
    assert.equal(list.items.length, 1);
    const [recommendation] = list.items;
    assert.equal(recommendation.match.findings[0].factId, confirmed.itemId);
    assert.equal(recommendation.match.findings[0].status, 'satisfied');
    const pins = {
      recommendationId: recommendation.recommendationId, evaluationId: recommendation.evaluationId,
      groupId: recommendation.groupId, opportunityVersionId: recommendation.match.opportunityVersionId,
      profileSnapshotId: recommendation.match.profileSnapshotId, criteriaVersionId: recommendation.criteriaVersionId,
    };
    assert.equal(pins.profileSnapshotId, snapshot.snapshotId);
    assert.equal(pins.opportunityVersionId, job.opportunityId);
    assert.equal(pins.criteriaVersionId, criteria.criteriaVersionId);
    assert.deepEqual((await otherTenant('matching', recommendations)).data.items, []);

    const { data: events } = await owner('matching', '/v1/internal/recommendation-events');
    assert.equal(events.items.length, 1);
    const [recommendationEvent] = events.items;
    assert.equal(recommendationEvent.data.recommendationId, pins.recommendationId);
    const { data: sync } = await owner('communication', notificationSync, post(undefined));
    assert.equal(sync.notificationsCreated, 1);
    assert.equal(sync.deliveryRequestIds.length, 1);
    assert.equal((await owner('communication', notificationSync, post(undefined))).data.notificationsCreated, 0);
    const claimPath = '/v1/internal/notification-delivery-requests/' + sync.deliveryRequestIds[0] + '/claims';
    const { data: claim } = await owner('communication', claimPath, post(undefined));
    const { data: receipt } = await owner('communication', claimPath + '/' + claim.claimId + '/result',
      post({ outcome: 'delivered', providerMessageId: 100 }));
    assert.equal(receipt.state, 'delivered');
    const { data: history } = await owner('communication', '/v1/notifications');
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].targetPath, '/app/jobs/' + job.opportunityId);
    assert.equal(history.items[0].telegramState, 'delivered');
    assert.deepEqual((await otherAccount('communication', '/v1/notifications')).data.items, []);
    return { pins, recommendationEvent };
  });

  const { version, pdfSha256 } = await stage('generate an evidence-backed CV and check it with ATS', async () => {
    const key = randomUUID();
    const { data: version } = await owner('resume', '/v1/recommendation-resumes', post(pins, 201, key));
    assert.deepEqual(version.recommendation.pins, pins);
    assert.deepEqual(version.recommendation.facts.map(entry => entry.sourceFactId), [fact.itemId]);
    const { data: replay } = await owner('resume', '/v1/recommendation-resumes', post(pins, 200, key));
    assert.deepEqual(replay, version);

    const root = '/v1/resumes/' + version.resumeId + '/versions/' + version.version;
    const { data: review } = await owner('resume', root + '/review');
    assert.equal(review.eligibleForPackage, false);
    await otherTenant('resume', root + '/review', { status: 404 });
    const { data: pdf } = await owner('resume', root + '/artifacts/pdf', { format: 'bytes' });
    const { data: docx } = await owner('resume', root + '/artifacts/docx', { format: 'bytes' });
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal(docx.subarray(0, 4).toString('hex'), '504b0304');
    const digest = bytes => createHash('sha256').update(bytes).digest('hex');
    const pdfSha256 = digest(pdf);
    assert.equal(version.artifacts.find(artifact => artifact.format === 'pdf').sha256, pdfSha256);
    assert.equal(version.artifacts.find(artifact => artifact.format === 'docx').sha256, digest(docx));

    const atsPdf = root + '/artifacts/pdf';
    const { data: extraction } = await owner('ats', atsPdf + '/extraction');
    assert.equal(extraction.artifactSha256, pdfSha256);
    assert.match(extraction.text, /Python/);
    assert.doesNotMatch(extraction.text, /Synthetic unverified marker/);
    const { data: docxExtraction } = await owner('ats', root + '/artifacts/docx/extraction');
    assert.equal(docxExtraction.artifactSha256, digest(docx));
    const normalizedText = text => text.trim().replace(/\s+/g, ' ');
    assert.equal(normalizedText(docxExtraction.text), normalizedText(extraction.text));
    const { data: structure } = await owner('ats', atsPdf + '/structure');
    assert.equal(structure.artifactSha256, pdfSha256);
    assert.ok(structure.technicalScore >= 0 && structure.technicalScore <= 100);
    const selection = new URLSearchParams({
      opportunityGroupId: job.groupId, opportunityVersionId: job.opportunityId,
    });
    const { data: relevance } = await owner('ats', atsPdf + '/relevance?' + selection);
    assert.equal(relevance.status, 'evaluated');
    assert.equal(relevance.artifactSha256, pdfSha256);
    assert.equal(relevance.opportunityVersionId, job.opportunityId);
    assert.ok(relevance.findings.some(finding => finding.requirement.description === 'Python' &&
      finding.status === 'mentioned'));
    await otherAccount('ats', atsPdf + '/structure', { status: 404 });

    await readOnly('resume', root + '/approval', post({ approved: true, pdfSha256 }, 403));
    const { data: approvedReview } = await owner('resume', root + '/approval',
      post({ approved: true, pdfSha256 }));
    assert.equal(approvedReview.eligibleForPackage, true);
    return { version, pdfSha256 };
  });

  await stage('BR-RES-011 owned resume export', async () => {
    const path = '/v1/resumes/export';
    await anonymous('resume', path, { status: 401 });
    await automation('resume', path, { status: 403 });
    await owner('resume', path + '?afterVersion=1', { status: 422 });
    await owner('resume', path + '?afterResumeId=' + version.resumeId, { status: 422 });

    const secondary = randomUUID();
    const register = (client, resumeId) => client('resume', '/v1/resumes/' + resumeId + '/versions',
      post({
        profileSnapshotId: snapshot.snapshotId,
        artifacts: [{ format: 'pdf', objectKey: randomUUID(), sha256: 'b'.repeat(64), byteSize: 19 }],
      }, 201));
    await register(owner, secondary);
    await register(owner, secondary);
    await register(otherAccount, version.resumeId);
    await register(otherTenant, version.resumeId);

    const records = [];
    const query = new URLSearchParams({ limit: '1' });
    for (let index = 0; index < 3; index++) {
      const { data: page, headers } = await readOnly('resume', path + '?' + query);
      assert.equal(headers.get('cache-control'), 'no-store');
      assert.equal(page.items.length, 1);
      records.push(page.items[0]);
      const cursor = page.nextAfter;
      if (index === 2) {
        assert.equal(cursor, null);
      } else {
        assert.deepEqual(cursor, { resumeId: page.items[0].resumeId, version: page.items[0].version });
        query.set('afterResumeId', cursor.resumeId);
        query.set('afterVersion', String(cursor.version));
      }
    }
    assert.deepEqual(records.filter(item => item.resumeId === secondary).map(item => item.version), [1, 2]);
    const exported = records.find(item => item.resumeId === version.resumeId);
    assert.equal(exported.profileSnapshotId, snapshot.snapshotId);
    assert.equal(exported.opportunityVersionId, version.opportunityVersionId);
    assert.deepEqual(exported.recommendation, version.recommendation);
    assert.equal(exported.approval.pdfSha256, pdfSha256);
    assert.deepEqual(exported.artifacts.map(item => item.format).sort(), ['docx', 'pdf']);
    for (const artifact of exported.artifacts) {
      assert.deepEqual(Object.keys(artifact).sort(), ['byteSize', 'downloadPath', 'format', 'sha256']);
      const { data: bytes } = await readOnly('resume', artifact.downloadPath, { format: 'bytes' });
      assert.equal(bytes.length, artifact.byteSize);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256);
      for (const foreign of [otherAccount, otherTenant]) {
        await foreign('resume', artifact.downloadPath, { status: 404 });
      }
    }
    for (const foreign of [otherAccount, otherTenant]) {
      const { data } = await foreign('resume', path);
      assert.equal(data.items.length, 1);
      assert.equal(data.items[0].resumeId, version.resumeId);
      assert.equal(data.items[0].approval, null);
      assert.equal(data.items[0].artifacts[0].sha256, 'b'.repeat(64));
    }
  });

  const { applicationId, submitted, interview } = await stage('approve and track the exact application', async () => {
    const { data: draft, headers } = await owner('application', '/v1/applications',
      post({ opportunityVersionId: pins.opportunityVersionId }, 201));
    const applicationId = draft.applicationId;
    const path = headers.get('Location');
    assert.equal(path, '/v1/applications/' + applicationId);
    assert.equal(draft.status, 'draft');
    const packagePins = {
      opportunityVersionId: pins.opportunityVersionId, resumeId: version.resumeId,
      resumeVersion: version.version, pdfSha256,
    };
    const approvalCommand = { approved: true, package: packagePins };
    await owner('application', path + '/approvals', post({ ...approvalCommand, approved: false }, 422));
    const approvalKey = randomUUID();
    const { data: approval } = await owner('application', path + '/approvals', post(approvalCommand, 201, approvalKey));
    assert.deepEqual(approval.package, packagePins);
    assert.equal(approval.approvedBy, accountId);
    const approvalReplay = await owner('application', path + '/approvals', post(approvalCommand, 201, approvalKey));
    assert.equal(approvalReplay.headers.get('Idempotency-Replayed'), 'true');
    assert.deepEqual(approvalReplay.data, approval);
    assert.equal((await owner('application', path)).data.status, 'ready_for_approval');
    await otherTenant('application', path, { status: 404 });
    await otherAccount('application', path + '/history', { status: 404 });

    await stage('BR-APP-012 owned approval receipts for account export', async () => {
      const approvalsPath = path + '/approvals';
      await anonymous('application', approvalsPath, { status: 401 });
      await automation('application', approvalsPath, { status: 403 });
      for (const unauthorized of [otherAccount, otherTenant]) {
        await unauthorized('application', approvalsPath, { status: 404 });
      }

      const { data: second } = await owner('application', approvalsPath, post(approvalCommand, 201));
      const reader = api(services, issue(accountId, tenantId, ['applications:read']));
      const { data: firstPage, headers: listHeaders } = await reader('application', approvalsPath + '?pageSize=1');
      assert.equal(listHeaders.get('cache-control'), 'no-store');
      assert.equal(firstPage.items.length, 1);
      const cursor = firstPage.page.nextCursor;
      assert.equal(cursor, firstPage.items[0].approvalId);
      const { data: finalPage } = await reader('application', approvalsPath + '?pageSize=1&cursor=' + cursor);
      assert.equal(finalPage.items.length, 1);
      assert.equal(finalPage.page.nextCursor, null);
      const expected = new Map([approval, second].map(item => [item.approvalId, item]));
      for (const item of [...firstPage.items, ...finalPage.items]) {
        assert.deepEqual(item, expected.get(item.approvalId));
        expected.delete(item.approvalId);
      }
      assert.equal(expected.size, 0);

      const { data: separate } = await owner('application', '/v1/applications',
        post({ opportunityVersionId: pins.opportunityVersionId, confirmSeparateApplication: true }, 201));
      const separateApprovals = '/v1/applications/' + separate.applicationId + '/approvals';
      assert.deepEqual((await reader('application', separateApprovals)).data,
        { items: [], page: { nextCursor: null } });
      const { data: invalid } = await reader('application', separateApprovals + '?cursor=' + cursor, {
        status: 400,
      });
      assert.equal(invalid.code, 'INVALID_APPROVAL_CURSOR');
    });

    const submittedCommand = { kind: 'transition', status: 'submitted', confirmSubmitted: true,
      note: 'Synthetic private application note.' };
    await owner('application', path + '/transitions',
      post({ ...submittedCommand, confirmSubmitted: false }, 409));
    assert.equal((await owner('application', path)).data.status, 'ready_for_approval');
    const { data: submitted } = await owner('application', path + '/transitions', post(submittedCommand, 201));
    assert.equal(submitted.submissionConfirmed, true);
    assert.equal(submitted.source, 'manual');
    assert.equal(submitted.reportedBy, accountId);

    const message = {
      channel: 'in_app', recipients: [{ reference: accountId, displayName: 'Synthetic owner' }],
      body: 'Review the follow-up for the ' + job.title + ' application ' + applicationId + '.',
    };
    const { data: messageDraft } = await owner('communication', '/v1/message-drafts', post({ message }, 201));
    const messageVersion = '/v1/message-drafts/' + messageDraft.draftId + '/versions/' + messageDraft.version;
    await owner('communication', messageVersion + '/deliveries',
      post({ approvalId: randomUUID(), confirmed: true }, 409));
    const { data: messageApproval } = await owner('communication', messageVersion + '/approval',
      post({ approved: true, contentSha256: messageDraft.contentSha256 }, 201));
    const delivery = { approvalId: messageApproval.approvalId, confirmed: true };
    await owner('communication', messageVersion + '/deliveries',
      post({ ...delivery, confirmed: false }, 422));
    const deliveryKey = randomUUID();
    const { data: receipt } = await owner('communication', messageVersion + '/deliveries',
      post(delivery, 201, deliveryKey));
    assert.equal(receipt.outcome.status, 'delivered');
    const deliveryReplay = await owner('communication', messageVersion + '/deliveries',
      post(delivery, 201, deliveryKey));
    assert.deepEqual(deliveryReplay.data, receipt);
    assert.equal(deliveryReplay.headers.get('Idempotency-Replayed'), 'true');
    const inbox = '/v1/in-app-messages/' + receipt.outcome.inAppMessageId;
    assert.deepEqual((await owner('communication', inbox)).data.message, messageDraft.message);
    await otherAccount('communication', inbox, { status: 404 });

    await stage('BR-COM-019 owned message export', async () => {
      const endpoint = '/v1/message-drafts/export';
      await anonymous('communication', endpoint, { status: 401 });
      await automation('communication', endpoint, { status: 403 });
      await owner('communication', endpoint + '?afterVersion=1', { status: 400 });
      const { data: revised } = await owner('communication',
        '/v1/message-drafts/' + messageDraft.draftId + '/versions',
        post({ baseVersion: messageDraft.version, message: { ...message, body: 'Synthetic revision' } }, 201));
      const create = (client, body) => client('communication', '/v1/message-drafts',
        post({ message: { ...message, body } }, 201));
      const { data: separate } = await create(owner, 'Synthetic separate draft');
      const reader = api(services, issue(accountId, tenantId, ['messages:drafts:read']));
      const expected = new Map([messageDraft, revised, separate].map(preview => [
        preview.draftId + ':' + preview.version,
        {
          preview,
          approval: preview === messageDraft ? messageApproval : null,
          delivery: preview === messageDraft ? receipt : null,
        },
      ]));
      const query = new URLSearchParams({ limit: '1' });
      for (let index = 0; index < 3; index++) {
        const { data: page, headers: exportHeaders } = await reader('communication', endpoint + '?' + query);
        assert.equal(exportHeaders.get('cache-control'), 'no-store');
        assert.equal(page.items.length, 1);
        const [item] = page.items;
        const key = item.preview.draftId + ':' + item.preview.version;
        assert.deepEqual(item, expected.get(key));
        expected.delete(key);
        if (index === 2) {
          assert.equal(page.nextAfter, null);
        } else {
          assert.deepEqual(page.nextAfter, { draftId: item.preview.draftId, version: item.preview.version });
          query.set('afterDraftId', page.nextAfter.draftId);
          query.set('afterVersion', String(page.nextAfter.version));
        }
      }
      assert.equal(expected.size, 0);
      for (const [foreign, label] of [[otherAccount, 'Other account'], [otherTenant, 'Other tenant']]) {
        const { data: preview } = await create(foreign, label);
        const { data } = await foreign('communication', endpoint);
        assert.deepEqual(data, { items: [{ preview, approval: null, delivery: null }], nextAfter: null });
        const { data: error } = await reader('communication', endpoint +
          '?afterDraftId=' + preview.draftId + '&afterVersion=' + preview.version, { status: 400 });
        assert.equal(error.code, 'INVALID_MESSAGE_EXPORT_CURSOR');
      }
    });

    const { data: interview } = await owner('application', path + '/transitions',
      post({ kind: 'transition', status: 'interview' }, 201));
    const { data: history } = await owner('application', path + '/history');
    const statuses = [...history.items].sort((a, b) => a.position - b.position).map(item => item.status);
    assert.deepEqual(statuses, ['submitted', 'interview']);
    return { applicationId, submitted, interview };
  });

  await stage('observe the private funnel through Analytics', async () => {
    const matchingPublisher = api(services, issue(accountId, tenantId, ['analytics:recommendations:ingest']));
    const applicationPublisher = api(services, issue(accountId, tenantId, ['analytics:applications:ingest']));
    const ingest = (publisher, event) => publisher('analytics', '/v1/internal/lifecycle-events/' + event.id, {
      method: 'PUT', body: event, status: 204, contentType: 'application/cloudevents+json',
    });
    await ingest(matchingPublisher, recommendationEvent);
    assert.equal((await ingest(matchingPublisher, recommendationEvent)).headers.get('Idempotency-Replayed'), 'true');
    for (const transition of [submitted, interview]) {
      await ingest(applicationPublisher, {
        specversion: '1.0', id: transition.transitionId,
        source: 'urn:careeros:application-service', type: 'com.careeros.application.status-recorded.v1',
        time: transition.reportedAt, correlationid: transition.correlationId, datacontenttype: 'application/json',
        data: { accountId, tenantId, applicationId, position: transition.position, phase: transition.phase,
          previousStatus: transition.previousStatus, status: transition.status },
      });
    }
    const dates = [recommendationEvent.time, submitted.reportedAt, interview.reportedAt]
      .map(value => new Date(value).toISOString().slice(0, 10)).sort();
    const nextDay = new Date(dates.at(-1) + 'T00:00:00.000Z');
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const period = new URLSearchParams({ from: dates[0], to: nextDay.toISOString().slice(0, 10) });
    const funnel = '/v1/analytics/funnel?' + period;
    const { data: report } = await owner('analytics', funnel);
    assert.equal(report.scope, 'owned_lifecycle_observations');
    assert.deepEqual(report.counts, {
      detected: 1, saved: null, applied: 1, interviewed: 1, offered: 0, accepted: null,
    });
    assert.deepEqual(report.conversions.find(item => item.fromStage === 'applied'), {
      fromStage: 'applied', toStage: 'interviewed', numerator: 1, denominator: 1, rate: 1,
    });
    for (const privateValue of [accountId, tenantId, applicationId, pdfSha256, submitted.note]) {
      assert.ok(!JSON.stringify(report).includes(privateValue));
    }
    for (const foreign of [otherAccount, otherTenant]) {
      const { data: empty } = await foreign('analytics', funnel);
      assert.ok(Object.values(empty.counts).every(count => count === null));
    }
  });
});
