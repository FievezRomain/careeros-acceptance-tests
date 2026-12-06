import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const web = new URL('../../apps/web/', import.meta.url);
const requireWeb = createRequire(new URL('package.json', web));
const load = name => import(pathToFileURL(requireWeb.resolve(name)).href);
const day = 86_400_000;
const start = Date.UTC(2026, 0, 1);
const environment = {
  VITE_OIDC_AUTHORITY: 'https://identity.example.invalid/realms/careeros',
  VITE_OIDC_CLIENT_ID: 'careeros-web',
  VITE_OIDC_REDIRECT_URI: 'https://web.example.invalid/auth/callback',
  VITE_OIDC_POST_LOGOUT_REDIRECT_URI: 'https://web.example.invalid/sign-in',
  VITE_PROFILE_API_BASE_URL: 'https://web.example.invalid/api/profile',
};

let vite, JSDOM, OidcSession;

before(async () => {
  ({ JSDOM } = await load('jsdom'));
  const { createServer } = await load('vite');
  vite = await createServer({
    root: fileURLToPath(web), configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, ws: false }, appType: 'custom',
  });
  ({ OidcSession } = await vite.ssrLoadModule('/src/auth/oidc-session.ts'));
});

after(async () => { await vite?.close(); });

function identityFixture(context, accessLifetime = 300_000) {
  // Every reopening gets fresh tab storage. The origin store and provider session persist.
  const browser = new JSDOM('', { url: 'https://web.example.invalid/app/profile' });
  context.after(() => browser.window.close());
  context.mock.method(Date, 'now', () => now);
  let now = start;
  let accessExpiresAt = start + accessLifetime;
  let activeUser = true;
  let revoked = false;
  let refreshes = 0;
  const user = {
    profile: { sub: 'synthetic-person', name: 'Synthetic Person' },
    refresh_token: 'fixture-refresh',
    access_token: 'fixture-access',
    get expired() { return now >= accessExpiresAt; },
    state: { returnTo: '/app/profile' },
  };
  const manager = {
    getUser: async () => activeUser ? user : null,
    signinRedirectCallback: async () => user,
    signinSilent: async () => {
      refreshes++;
      if (revoked) return null;
      accessExpiresAt = now + accessLifetime;
      return user;
    },
    removeUser: async () => { activeUser = false; },
    signoutRedirect: async () => { revoked = true; },
  };
  return {
    tab: () => new OidcSession(environment, browser.window.localStorage, manager),
    at: offset => { now = start + offset; },
    revoked: () => { revoked = true; },
    refreshes: () => refreshes,
  };
}

test('BR-ACC-007: active return renews beyond token expiry and starts another five days', async context => {
  const fixture = identityFixture(context);
  const initial = fixture.tab();
  const signIn = await initial.completeSignIn();
  assert.equal(signIn.returnTo, '/app/profile');
  fixture.at(301_000);
  assert.equal((await initial.restore(true)).user.subject, 'synthetic-person');
  assert.ok(await initial.getAccessToken());
  fixture.at(4 * day);
  const reopened = fixture.tab();
  assert.equal((await reopened.restore(true)).user.subject, 'synthetic-person');
  fixture.at(8 * day);
  assert.equal((await fixture.tab().restore(true)).user.subject, 'synthetic-person');
  assert.equal(fixture.refreshes(), 3);
});

test('BR-ACC-007: passive reads cannot renew an idle session', async context => {
  const fixture = identityFixture(context);
  const tab = fixture.tab();
  await tab.completeSignIn();
  fixture.at(4 * day);
  assert.equal((await tab.restore()).user.subject, 'synthetic-person');
  assert.equal(await tab.getAccessToken(), null);
  fixture.at(5 * day);
  assert.equal(await fixture.tab().restore(true), null);
  assert.equal(fixture.refreshes(), 0);
});

test('BR-ACC-007: the provider expiry drives automatic renewal', async context => {
  const hour = 3_600_000;
  const fixture = identityFixture(context, hour);
  const tab = fixture.tab();
  await tab.completeSignIn();
  for (const beforeExpiry of [301_000, 30 * 60_000, hour - 1]) {
    fixture.at(beforeExpiry);
    assert.ok(await tab.restore(true));
    assert.ok(await tab.getAccessToken());
    assert.equal(fixture.refreshes(), 0);
  }
  fixture.at(hour);
  await Promise.all([tab.restore(true), tab.restore(true)]);
  assert.ok(await tab.getAccessToken());
  assert.equal(fixture.refreshes(), 1);
});

test('BR-ACC-001 BR-ACC-007: refused renewal requires another sign-in', async context => {
  const fixture = identityFixture(context);
  const first = fixture.tab();
  const second = fixture.tab();
  await first.completeSignIn();
  fixture.at(301_000);
  fixture.revoked();
  assert.equal(await second.restore(true), null);
  assert.equal(await first.getAccessToken(), null);
});

test('BR-ACC-001 BR-ACC-007: logout in one tab ends all tabs', async context => {
  const fixture = identityFixture(context);
  await fixture.tab().completeSignIn();
  await fixture.tab().signOut();
  assert.equal(await fixture.tab().restore(true), null);
});
