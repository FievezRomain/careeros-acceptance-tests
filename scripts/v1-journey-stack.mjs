import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../../', import.meta.url));
const fixture = fileURLToPath(new URL('./v1-journey-service.py', import.meta.url));
const audience = 'careeros-journey-fixture';
const platform = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
const timeout = 120_000;

export function readAccountArchive(archive) {
  const python = join(workspace, 'services', 'identity-service', '.venv', ...platform);
  return JSON.parse(execFileSync(python, ['-c', [
    'import hashlib, io, json, sys, zipfile',
    'with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:',
    '    print(json.dumps({entry: json.loads(archive.read(entry)) if entry.endswith(".json")',
    '                      else hashlib.sha256(archive.read(entry)).hexdigest()',
    '                      for entry in archive.namelist()}))',
  ].join('\n')], { input: archive, maxBuffer: 8 * 1024 * 1024 }));
}

function fixtureEnvironment() {
  const system = new Set(['path', 'systemroot', 'windir', 'temp', 'tmp', 'tmpdir', 'ld_library_path']);
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => system.has(key.toLowerCase()))),
    PYTHONUTF8: '1',
    PYTHONNOUSERSITE: '1',
  };
}

function startService(service, config, directory, children) {
  const repo = service === 'gateway' ? 'ai-gateway' : service + '-service';
  const python = join(workspace, 'services', repo, '.venv', ...platform);
  const child = spawn(python, [fixture, service], {
    cwd: directory,
    env: fixtureEnvironment(),
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  children.push({ child, closed });

  return new Promise((resolve, reject) => {
    const output = createInterface({ input: child.stdout });
    const timer = setTimeout(() => reject(new Error('Fixture did not become ready: ' + service)), timeout);
    const finish = (callback, value) => {
      clearTimeout(timer);
      output.close();
      callback(value);
    };
    child.once('error', error => finish(reject, new Error(
      'Could not start ' + repo + '. Install its locked development environment.',
      { cause: error },
    )));
    child.once('close', code => finish(reject, new Error(service + ' fixture exited with code ' + code)));
    child.stdin.on('error', error => finish(reject, error));
    output.on('line', line => {
      const match = /^fixture-port=(\d{1,5})$/.exec(line);
      if (match) finish(resolve, 'http://127.0.0.1:' + match[1]);
    });
    child.stdin.write(JSON.stringify(config) + '\n');
  });
}

export async function startJourneyStack(t) {
  const directory = await mkdtemp(join(tmpdir(), 'careeros-v1-journey-'));
  const children = [];
  let closing = false;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyId = 'synthetic-journey-rsa';
  const jwks = JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: keyId, alg: 'RS256', use: 'sig' }] });
  const identity = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/realms/fixture/jwks') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(jwks);
    } else {
      response.writeHead(404).end();
    }
  });
  t.after(async () => {
    closing = true;
    await Promise.all(children.map(async ({ child, closed }) => {
      if (!child.stdin.destroyed) child.stdin.end();
      const exited = await Promise.race([closed.then(() => true), delay(7000, false, { ref: false })]);
      if (!exited) child.kill('SIGKILL');
      await closed;
    }));
    if (identity.listening) {
      await new Promise(resolve => identity.close(resolve));
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  identity.listen(0, '127.0.0.1');
  await once(identity, 'listening');
  const issuer = 'http://127.0.0.1:' + identity.address().port + '/realms/fixture';

  function issue(accountId, tenantId, scopes) {
    const encode = object => Buffer.from(JSON.stringify(object)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const header = encode({ alg: 'RS256', typ: 'JWT', kid: keyId });
    const claims = encode({
      iss: issuer, aud: audience, sub: accountId, tenant_id: tenantId,
      scope: scopes.join(' '), iat: now, exp: now + 900,
    });
    const message = header + '.' + claims;
    return message + '.' + sign('RSA-SHA256', Buffer.from(message), privateKey).toString('base64url');
  }

  const services = {};
  async function start(service, dependencies = []) {
    await Promise.all(dependencies);
    if (closing) throw new Error('Fixture is shutting down');
    services[service] = await startService(
      service, { issuer, audience, services: { ...services } }, directory, children,
    );
  }
  const profile = start('profile');
  const gateway = start('gateway');
  const matching = start('matching');
  const analytics = start('analytics');
  const job = start('job', [gateway]);
  const resume = start('resume', [profile, job, matching]);
  const communication = start('communication', [matching]);
  const ats = start('ats', [resume, matching]);
  const application = start('application', [job, resume]);
  const identityApi = start('identity', [profile, job, resume, application, communication]);
  await Promise.all([analytics, ats, identityApi]);
  return { issue, services };
}
