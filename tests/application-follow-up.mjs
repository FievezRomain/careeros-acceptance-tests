import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const workflowFile = new URL('../../automation/n8n/workflows/v1-039-application-follow-up.json', import.meta.url);
const image = 'docker.n8n.io/n8nio/n8n:2.49.7';
const id = (value) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const applicationId = id(1);
const draftId = id(2);
const approvalId = id(3);
const ownerId = id(4);
const digest = 'a'.repeat(64);
const authorization = 'Bearer acceptance-user';
const correlationId = id(5);
const ingress = randomUUID();
const day = 86_400_000;

const window = (index, status, ageDays) => ({
  applicationId, position: index, status, transitionId: id(100 + index), reportedBy: ownerId,
  reportedAt: new Date(Date.now() - ageDays * day).toISOString(),
});

function scenario(history) {
  return {
    history, calls: [], drafts: new Map(), receipts: new Map(), approval: false,
    writeFailures: 0, afterPreview: null, receiptFailure: false,
  };
}

let state = scenario([]);
const host = createServer(async (req, res) => {
  const send = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  try {
    const url = new URL(req.url, 'http://localhost');
    const [, , , routeId, , version, action] = url.pathname.split('/');
    if (req.headers.authorization !== authorization) return send(401, {});
    assert.equal(req.headers['x-correlation-id'], correlationId);
    let input;
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      assert.ok(body, 'Expected a JSON body for POST ' + url.pathname);
      input = JSON.parse(body);
    }
    const key = req.headers['idempotency-key'];
    state.calls.push({ path: url.pathname, query: url.searchParams, key, input });

    if (url.pathname === `/v1/applications/${applicationId}/history`) {
      assert.equal(url.searchParams.get('pageSize'), '100');
      const cursor = url.searchParams.get('cursor');
      const start = cursor ? state.history.findIndex(item => item.transitionId === cursor) + 1 : 0;
      const items = state.history.slice(start, start + 1);
      return send(200, { items, page: { nextCursor: start + 1 < state.history.length ? items[0].transitionId : null } });
    }
    if (url.pathname.startsWith('/v1/applications/')) return send(404, {});

    if (url.pathname === '/v1/message-drafts' && req.method === 'POST') {
      assert.match(key, /^follow-up-draft:v1:/);
      assert.equal(input.message.channel, 'in_app');
      assert.equal(input.message.recipients[0].reference, ownerId);
      if (!state.drafts.has(key)) state.drafts.set(key, { draftId, version: 1, contentSha256: digest, message: input.message });
      return send(201, state.drafts.get(key));
    }

    if (routeId !== draftId || version !== '1') return send(404, {});
    const preview = [...state.drafts.values()][0];
    if (action === 'preview' && req.method === 'GET') {
      if (state.afterPreview) state.history.push(state.afterPreview);
      return send(200, preview);
    }
    if (action === 'deliveries' && req.method === 'POST') {
      assert.deepEqual(input, { confirmed: true, approvalId });
      assert.equal(key, `follow-up-delivery:v1:${draftId}:1`);
      if (!state.approval) return send(409, { code: 'approval_missing' });
      const existing = state.receipts.get(key);
      if (existing) return send(200, existing);
      const outcome = state.receiptFailure
        ? { status: 'failed', failureCode: 'channel_unavailable', retrySafe: false }
        : { status: 'delivered', inAppMessageId: id(9) };
      const receipt = { draftId, version: 1, approvalId, deliveryId: id(8), contentSha256: digest, outcome };
      if (state.writeFailures > 0) {
        state.writeFailures -= 1;
        if (state.writeFailures === 0 && !state.receiptFailure) state.receipts.set(key, receipt);
        return send(503, {});
      }
      state.receipts.set(key, receipt);
      return send(201, receipt);
    }

    assert.fail(`Unexpected mock request ${req.method} ${url.pathname}`);
  } catch (error) {
    state.mockError = error;
    send(500, {});
  }
});

async function listen(server) {
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  return server.address().port;
}

function command(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: 'ignore' });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Docker exited with code ${code}`)));
  });
}

const directory = await mkdtemp(join(tmpdir(), 'careeros-follow-up-'));
const name = `careeros-follow-up-${randomUUID()}`;
let logs = '';
let worker;
let workerError;
let workerExit;
try {
  const servicePort = await listen(host);
  const portFinder = createServer();
  const webhookPort = await listen(portFinder);
  await new Promise(resolve => portFinder.close(resolve));
  const workflow = JSON.parse(await readFile(workflowFile, 'utf8'));
  assert.equal(workflow.active, false);
  workflow.id = 'careerosFollowupAcceptance';
  const webhook = workflow.nodes.find(node => node.type === 'n8n-nodes-base.webhook');
  assert.equal(webhook.credentials.httpHeaderAuth.name, 'CAREEROS_FOLLOW_UP_INGRESS');
  const credentialId = 'careerosFollowupIngress';
  webhook.credentials.httpHeaderAuth.id = credentialId;
  await writeFile(join(directory, 'workflow.json'), JSON.stringify(workflow), { mode: 0o644 });
  await writeFile(join(directory, 'credentials.json'), JSON.stringify([{
    id: credentialId, name: webhook.credentials.httpHeaderAuth.name, type: 'httpHeaderAuth',
    data: { name: 'X-CareerOS-Workflow-Key', value: ingress },
  }]), { mode: 0o644 });
  // The CI runner and container use different UIDs. The fixtures contain only ephemeral test data.
  await chmod(directory, 0o755);

  worker = spawn('docker', [
    'run', '--rm', '--name', name, '--network', 'host',
    '--mount', `type=bind,src=${directory},dst=/fixtures,readonly`,
    '-e', `N8N_PORT=${webhookPort}`, '-e', 'N8N_LISTEN_ADDRESS=127.0.0.1', '-e', 'N8N_USER_FOLDER=/tmp',
    '-e', 'N8N_BLOCK_ENV_ACCESS_IN_NODE=false', '-e', 'N8N_DIAGNOSTICS_ENABLED=false',
    '-e', 'N8N_VERSION_NOTIFICATIONS_ENABLED=false', '-e', 'N8N_PERSONALIZATION_ENABLED=false',
    '-e', `APPLICATION_SERVICE_URL=http://127.0.0.1:${servicePort}`,
    '-e', `COMMUNICATION_SERVICE_URL=http://127.0.0.1:${servicePort}`,
    '--entrypoint', '/bin/sh', image, '-ec',
    'n8n import:credentials --input=/fixtures/credentials.json && n8n import:workflow --input=/fixtures/workflow.json && n8n publish:workflow --id=careerosFollowupAcceptance && exec n8n start',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [worker.stdout, worker.stderr]) {
    stream.on('data', chunk => { logs = (logs + chunk).slice(-12000); });
  }
  worker.once('error', error => { workerError = error; });
  worker.once('exit', (code) => { workerExit = code; });

  const origin = `http://127.0.0.1:${webhookPort}`;
  const startDeadline = Date.now() + 180_000;
  let ready = false;
  while (!ready && Date.now() < startDeadline && workerExit === undefined && !workerError) {
    ready = await fetch(origin + '/webhook/v1/application-follow-ups', {
      method: 'POST', body: '{}', signal: AbortSignal.timeout(1000),
      headers: { 'Content-Type': 'application/json', 'X-CareerOS-Workflow-Key': 'readiness-probe' },
    }).then(response => response.status === 403, () => false);
    if (!ready) await sleep(500);
  }
  if (workerError) throw workerError;
  assert.ok(ready, `n8n did not become ready, exit code ${workerExit}`);
  const prepare = { action: 'prepare', applicationId, delayDays: 3 };
  const deliver = {
    ...prepare, action: 'deliver', draftId, version: 1, contentSha256: digest, approvalId, confirmed: true,
  };
  async function request(body, { status = 200, workflowKey = ingress, bearer = authorization } = {}) {
    const response = await fetch(origin + '/webhook/v1/application-follow-ups', {
      method: 'POST', signal: AbortSignal.timeout(45_000),
      headers: {
        'Content-Type': 'application/json', 'X-CareerOS-Workflow-Key': workflowKey,
        Authorization: bearer, 'X-Correlation-ID': correlationId,
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    const payload = response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text;
    if (state.mockError) throw state.mockError;
    assert.equal(response.status, status, JSON.stringify(payload));
    return payload;
  }
  const deliveries = () => state.calls.filter(call => call.path.endsWith('/deliveries'));

  state = scenario([window(1, 'submitted', 7), window(2, 'acknowledged', 1)]);
  assert.equal((await request(prepare)).status, 'not_due');
  assert.equal((await request({ ...prepare, delayDays: 1 })).status, 'draft_ready');
  assert.equal(state.calls[1].query.get('cursor'), id(101));
  assert.equal((await request({ ...prepare, delayDays: 0 }, { status: 422 })).code, 'invalid_follow_up_command');
  await request(prepare, { status: 403, workflowKey: randomUUID() });
  await request(prepare, { status: 401, bearer: 'Bearer different-user' });
  await request({ ...prepare, applicationId: id(999) }, { status: 404 });
  assert.equal(deliveries().length, 0);
  console.log('PASS BR-COM-005 / BR-ACC-002: owner and ingress checks, pagination and the chosen delay use the latest activity.');

  state = scenario([window(1, 'submitted', 7), window(2, 'withdrawn', 1)]);
  assert.deepEqual(await request(prepare), { status: 'cancelled' });
  assert.equal(state.drafts.size, 0);
  state = scenario([window(1, 'submitted', 7)]);
  await request(prepare);
  state.approval = true;
  state.afterPreview = window(2, 'rejected', 0);
  assert.deepEqual(await request(deliver), { status: 'cancelled' });
  assert.equal(deliveries().length, 0);
  console.log('PASS BR-COM-005: cancellation prevents preparation and is rechecked before delivery.');

  state = scenario([window(1, 'submitted', 7)]);
  assert.equal((await request(prepare)).draftId, draftId);
  assert.equal((await request(prepare)).draftId, draftId);
  assert.equal(state.drafts.size, 1);
  assert.equal(deliveries().length, 0);
  await request({ ...deliver, confirmed: false }, { status: 422 });
  assert.equal(deliveries().length, 0);
  await request({ ...deliver, contentSha256: 'b'.repeat(64) }, { status: 409 });
  assert.equal(deliveries().length, 0);
  await request(deliver, { status: 409 });
  assert.equal(deliveries().length, 1);
  assert.equal(state.receipts.size, 0);
  console.log('PASS BR-COM-001 / BR-COM-002 / BR-COM-006: preparation is idempotent and delivery requires the reviewed preview, approval and confirmation.');

  state.approval = true;
  state.writeFailures = 1;
  const received = await request(deliver);
  assert.deepEqual(received, { status: 'delivered', deliveryId: id(8), inAppMessageId: id(9) });
  assert.deepEqual(await request(deliver), received);
  assert.equal(deliveries().length, 4);
  assert.equal(new Set(deliveries().map(call => call.key)).size, 1);
  assert.equal(state.receipts.size, 1);
  console.log('PASS BR-COM-003: an ambiguous failure retries with the same key and replays one receipt.');

  state = scenario([window(1, 'submitted', 7)]);
  state.approval = true;
  state.receiptFailure = true;
  state.writeFailures = 3;
  await request(prepare);
  assert.deepEqual(await request(deliver, { status: 503 }), {
    code: 'dependency_unavailable', operation: 'delivery', retrySafe: true,
  });
  assert.equal(deliveries().length, 3);
  assert.deepEqual(await request(deliver), {
    status: 'delivery_failed', deliveryId: id(8), failureCode: 'channel_unavailable', retrySafe: false,
  });
  assert.equal(deliveries().length, 4);
  console.log('PASS BR-COM-004: retries are bounded and a recorded failed receipt stops retries.');
} catch (error) {
  if (logs) console.error(logs);
  throw error;
} finally {
  if (worker?.pid) await command(['rm', '--force', name]).catch(() => worker.kill());
  host.close();
  await rm(directory, { recursive: true, force: true });
}
