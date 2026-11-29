import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const correlationId = randomUUID();
const requestId = randomUUID();
const offerId = randomUUID();
const chatId = 7850019;
const code = 'c'.repeat(43);
const relayCredential = randomUUID();
const botCredential = randomUUID();
const ownerBearer = 'Bearer synthetic-owner';
const botBearer = 'Bearer synthetic-bot-actor';
const workflowNames = ['telegram-notifications', 'telegram-bot-linking'];
const webhookPaths = ['telegram-notifications', 'telegram-bot-updates'];
const credentialHeaders = ['X-CareerOS-Workflow-Key', 'X-Telegram-Bot-Api-Secret-Token'];
const credentials = [relayCredential, botCredential];
const claimPath = '/v1/internal/notification-delivery-requests/' + requestId + '/claims';
const offerUrl = 'https://careeros.example.invalid/app/jobs/' + offerId;
let state;
let fixtureFailure;

function scenario(providerResponses, options = {}) {
  state = {
    providerResponses: [...providerResponses], providerCalls: [], reports: [],
    challengeCalls: [], challengeUpdates: new Set(), claim: null, attempt: 0,
    progress: null, reportFailures: 0, unavailable: false, ...options,
  };
}

const downstream = createServer(async (req, res) => {
  function reply(status, body, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  }
  try {
    assert.equal(req.method, 'POST');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url.startsWith('/bot')) {
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers['x-correlation-id'], undefined);
      state.providerCalls.push(body);
      const next = state.providerResponses.shift();
      assert.ok(next, 'Unexpected duplicate Telegram send');
      return reply(next.status, next.body);
    }
    if (req.url === '/v1/internal/telegram-link-challenges') {
      assert.equal(req.headers.authorization, botBearer);
      assert.deepEqual(body, { updateId: 450, chatId, senderId: chatId, chatType: 'private' });
      state.challengeCalls.push(body);
      const replay = state.challengeUpdates.has(body.updateId);
      state.challengeUpdates.add(body.updateId);
      return reply(201, { code, expiresAt: new Date(Date.now() + 600_000).toISOString() },
        replay ? { 'Idempotency-Replayed': 'true' } : {});
    }
    assert.equal(req.headers.authorization, ownerBearer);
    assert.equal(req.headers['x-correlation-id'], correlationId);
    if (req.url === claimPath) {
      assert.deepEqual(body, {});
      const progress = state.progress;
      if (progress && (progress.state !== 'retry_scheduled' || Date.parse(progress.retryAt) > Date.now())) {
        return reply(200, progress);
      }
      if (state.unavailable) return reply(409, {});
      state.claim = randomUUID();
      state.attempt += 1;
      state.progress = { state: 'sending', retryAt: null };
      return reply(200, {
        state: 'granted', claimId: state.claim, attempt: state.attempt,
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
        request: {
          requestId, channel: 'telegram', recipientReference: String(chatId),
          reason: 'new_matching_opportunity', targetPath: '/app/jobs/' + offerId, notificationCount: 1,
        },
      });
    }
    assert.equal(req.url, claimPath + '/' + state.claim + '/result');
    state.reports.push(body);
    if (state.reportFailures > 0) {
      state.reportFailures -= 1;
      return reply(503, {});
    }
    state.progress = body.outcome === 'rate_limited'
      ? { state: 'retry_scheduled', retryAt: new Date(Date.now() + body.retryAfterSeconds * 1000).toISOString() }
      : { state: body.outcome, retryAt: null };
    return reply(200, state.progress);
  } catch (error) {
    fixtureFailure = error;
    return reply(500, {});
  }
});

async function listen(server) {
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  return server.address().port;
}

const directory = await mkdtemp(join(tmpdir(), 'careeros-telegram-'));
const container = 'careeros-telegram-' + randomUUID();
const workflowIds = ['careerosTelegramDeliveryAcceptance', 'careerosTelegramLinkAcceptance'];
let logs = '';
let worker;
let workerError;
let workerExit;

try {
  const downstreamOrigin = 'http://127.0.0.1:' + await listen(downstream);
  const portFinder = createServer();
  const port = await listen(portFinder);
  await new Promise(resolve => portFinder.close(resolve));
  const credentialRecords = [];
  for (const [index, name] of workflowNames.entries()) {
    const source = new URL('../../automation/n8n/workflows/v1-053-' + name + '.json', import.meta.url);
    const workflow = JSON.parse(await readFile(source, 'utf8'));
    assert.equal(workflow.active, false);
    workflow.id = workflowIds[index];
    const ingress = workflow.nodes[0].credentials.httpHeaderAuth;
    ingress.id = workflow.id + 'Credential';
    credentialRecords.push({
      id: ingress.id, name: ingress.name, type: 'httpHeaderAuth',
      data: { name: credentialHeaders[index], value: credentials[index] },
    });
    const providerCalls = workflow.nodes.filter(node => node.parameters.url?.includes('https://api.telegram.org'));
    assert.equal(providerCalls.length, 1);
    for (const node of providerCalls) {
      node.parameters.url = node.parameters.url.replace('https://api.telegram.org', downstreamOrigin);
    }
    await writeFile(join(directory, name + '.json'), JSON.stringify(workflow), { mode: 0o644 });
  }
  await writeFile(join(directory, 'credentials.json'), JSON.stringify(credentialRecords), { mode: 0o644 });
  await chmod(directory, 0o755);

  const setup = [
    'n8n import:credentials --input=/fixtures/credentials.json',
    ...workflowNames.map(name => 'n8n import:workflow --input=/fixtures/' + name + '.json'),
    ...workflowIds.map(id => 'n8n publish:workflow --id=' + id),
    'exec n8n start',
  ].join(' && ');
  worker = spawn('docker', [
    'run', '--rm', '--name', container, '--network', 'host',
    '--mount', 'type=bind,src=' + directory + ',dst=/fixtures,readonly',
    '-e', 'N8N_PORT=' + port, '-e', 'N8N_LISTEN_ADDRESS=127.0.0.1', '-e', 'N8N_USER_FOLDER=/tmp',
    '-e', 'N8N_BLOCK_ENV_ACCESS_IN_NODE=false', '-e', 'N8N_DIAGNOSTICS_ENABLED=false',
    '-e', 'N8N_VERSION_NOTIFICATIONS_ENABLED=false', '-e', 'N8N_PERSONALIZATION_ENABLED=false',
    '-e', 'COMMUNICATION_SERVICE_URL=' + downstreamOrigin,
    '-e', 'CAREEROS_WEB_URL=https://careeros.example.invalid',
    '-e', 'CAREEROS_TELEGRAM_BOT_TOKEN=12345:synthetic-bot-token-not-live',
    '-e', 'CAREEROS_TELEGRAM_BOT_ACTOR_TOKEN=synthetic-bot-actor',
    '--entrypoint', '/bin/sh', 'docker.n8n.io/n8nio/n8n:2.49.7', '-ec', setup,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [worker.stdout, worker.stderr]) {
    stream.on('data', chunk => { logs = (logs + chunk).slice(-12000); });
  }
  worker.once('error', error => { workerError = error; });
  worker.once('exit', exit => { workerExit = exit; });

  function webhook(index, body, credential = credentials[index], timeout = 45_000) {
    return fetch('http://127.0.0.1:' + port + '/webhook/v1/' + webhookPaths[index], {
      method: 'POST', signal: AbortSignal.timeout(timeout), body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json', [credentialHeaders[index]]: credential,
        ...(index === 0 ? { Authorization: ownerBearer, 'X-Correlation-ID': correlationId } : {}),
      },
    });
  }
  const deadline = Date.now() + 180_000;
  let ready = false;
  while (!ready && Date.now() < deadline && workerExit === undefined && !workerError) {
    const statuses = await Promise.all([0, 1].map(index =>
      webhook(index, {}, 'unrecognized-readiness-probe', 1000)
        .then(async response => { await response.text(); return response.status; }, () => null)));
    ready = statuses.every(status => status === 403);
    if (!ready) await sleep(500);
  }
  if (workerError) throw workerError;
  assert.ok(ready, 'n8n did not register both protected webhooks, exit ' + workerExit);

  async function verify(index, body, status, result) {
    const response = await webhook(index, body);
    const text = await response.text();
    if (fixtureFailure) throw fixtureFailure;
    assert.equal(response.status, status, text);
    const payload = JSON.parse(text);
    assert.equal(payload.state, result);
    assert.deepEqual(Object.keys(payload).sort(), result === 'retry_scheduled' ? ['retryAt', 'state'] : ['state']);
    return payload;
  }
  const dispatch = (outcome, status = 200) => verify(0, { requestId }, status, outcome);
  const success = { status: 200, body: { ok: true, result: { message_id: 321, chat: { id: chatId } } } };

  scenario([], { unavailable: true });
  await dispatch('unavailable', 409);
  assert.equal(state.providerCalls.length, 0);

  scenario([success], { reportFailures: 1 });
  await dispatch('delivered');
  await dispatch('delivered');
  assert.equal(state.providerCalls.length, 1);
  assert.deepEqual(Object.keys(state.providerCalls[0]).sort(), ['chat_id', 'link_preview_options', 'text']);
  assert.equal(state.providerCalls[0].chat_id, String(chatId));
  assert.equal(state.providerCalls[0].text.split('\n').at(-1), offerUrl);
  assert.deepEqual(state.providerCalls[0].link_preview_options, { is_disabled: true });
  assert.deepEqual(state.reports, Array(2).fill({ outcome: 'delivered', providerMessageId: 321 }));

  scenario([{ status: 429, body: { ok: false, error_code: 429, parameters: { retry_after: 1 } } }, success]);
  await dispatch('delivered');
  assert.equal(state.attempt, 2);
  assert.equal(state.providerCalls.length, 2);
  assert.deepEqual(state.reports, [
    { outcome: 'rate_limited', retryAfterSeconds: 1 }, { outcome: 'delivered', providerMessageId: 321 },
  ]);

  scenario([{ status: 429, body: { ok: false, error_code: 429, parameters: { retry_after: 75 } } }]);
  const deferred = await dispatch('retry_scheduled', 202);
  assert.ok(Date.parse(deferred.retryAt) > Date.now() + 60_000);
  assert.deepEqual(await dispatch('retry_scheduled', 202), deferred);
  assert.equal(state.providerCalls.length, 1);

  for (const [status, outcome] of [[403, 'failed'], [502, 'uncertain']]) {
    scenario([{ status, body: { ok: false, error_code: status } }]);
    await dispatch(outcome);
    await dispatch(outcome);
    assert.equal(state.providerCalls.length, 1);
    assert.deepEqual(state.reports, [{ outcome }]);
  }
  console.log('PASS BR-COM-012/013/015/018: private Telegram delivery retries only an explicit rate limit and reports one result.');

  scenario([success]);
  const update = {
    update_id: 450,
    message: { chat: { id: chatId, type: 'private' }, from: { id: chatId, is_bot: false }, text: '/start' },
  };
  await verify(1, { ...update, message: { ...update.message, chat: { id: chatId, type: 'group' } } }, 200, 'ignored');
  const forbidden = await webhook(1, update, randomUUID());
  assert.equal(forbidden.status, 403);
  await forbidden.text();
  assert.equal(state.challengeCalls.length, 0);
  await verify(1, update, 200, 'code_sent');
  await verify(1, update, 200, 'ignored');
  assert.equal(state.challengeCalls.length, 2);
  assert.equal(state.providerCalls.length, 1);
  assert.equal(state.providerCalls[0].chat_id, chatId);
  assert.ok(state.providerCalls[0].text.endsWith(code));
  console.log('PASS BR-COM-014: one challenge reply in the private chat, with duplicate Telegram updates suppressed.');
} catch (error) {
  if (logs) console.error(logs);
  throw error;
} finally {
  if (worker?.pid) {
    await new Promise(resolve => {
      const cleanup = spawn('docker', ['rm', '--force', container], { stdio: 'ignore' });
      cleanup.once('error', () => { worker.kill(); resolve(); });
      cleanup.once('exit', () => resolve());
    });
  }
  downstream.close();
  await rm(directory, { recursive: true, force: true });
}
