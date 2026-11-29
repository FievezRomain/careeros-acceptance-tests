import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const web = new URL('../../apps/web/', import.meta.url);
const requireWeb = createRequire(new URL('package.json', web));
const load = (name) => import(pathToFileURL(requireWeb.resolve(name)).href);
const subject = '12345678-0000-4000-8000-000000000801';
const endpoint = '/v1/analytics/funnel';
const sourceToken = 'synthetic-user-token';
const privateMarker = 'Synthetic private report detail';
const countFixture = { detected: 14, saved: null, applied: 8, interviewed: 2, offered: 0, accepted: null };
const stages = ['detected', 'saved', 'applied', 'interviewed', 'offered', 'accepted'];

let vite, dom, react, render, fireEvent, within, waitFor, createMemoryRouter, RouterProvider;
let routes, AuthProvider, AnalyticsContext, HttpAnalytics;
before(async () => {
  const { JSDOM } = await load('jsdom');
  dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { url: 'http://localhost/app' });
  globalThis.window = dom.window;
  globalThis.document = window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  react = requireWeb('react');
  const testing = requireWeb('@testing-library/react');
  testing.configure({ asyncUtilTimeout: 10000 });
  ({ render, fireEvent, within, waitFor } = testing);
  ({ createMemoryRouter, RouterProvider } = requireWeb('react-router-dom'));
  const { createServer } = await load('vite');
  vite = await createServer({
    root: fileURLToPath(web), configFile: false, esbuild: { jsx: 'automatic' },
    optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false }, appType: 'custom',
  });
  ({ routes } = await vite.ssrLoadModule('/src/app/router.tsx'));
  ({ AuthProvider } = await vite.ssrLoadModule('/src/auth/auth-provider.tsx'));
  ({ AnalyticsContext, HttpAnalytics } = await vite.ssrLoadModule('/src/analytics/analytics-client.ts'));
});
after(async () => {
  await vite?.close();
  dom?.window.close();
});

function open(api, { anonymous = false, path = '/app/analytics' } = {}) {
  const calls = [];
  const session = {
    restore: async () => anonymous ? null : { user: { subject, displayName: 'Synthetic Owner' } },
    onSessionChanged: () => () => {},
    getAccessToken: async () => sourceToken,
  };
  const fetchPort = async (url, options) => {
    const request = new Request(url, options);
    const address = new URL(request.url);
    assert.equal(address.origin, 'https://analytics.example.invalid');
    assert.equal(address.pathname, endpoint);
    assert.equal(request.method, 'GET');
    assert.equal(request.headers.get('authorization'), 'Bearer ' + sourceToken);
    assert.match(request.headers.get('x-correlation-id') ?? '', /^[a-f0-9-]{36}$/);
    assert.equal(request.cache, 'no-store');
    assert.equal(request.redirect, 'error');
    assert.deepEqual([...address.searchParams.keys()], ['from', 'to']);
    const call = { period: Object.fromEntries(address.searchParams), signal: options.signal };
    calls.push(call);
    return api(call, calls.length);
  };
  const analytics = new HttpAnalytics('https://analytics.example.invalid/', session, fetchPort);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const view = render(react.createElement(AuthProvider, { sessionPort: session },
    react.createElement(AnalyticsContext.Provider, { value: analytics },
      react.createElement(RouterProvider, { router }))));
  return { view, calls };
}

function response(period, counts = countFixture) {
  const numerators = [null, null, counts.interviewed, counts.offered, null];
  return Response.json({
    period, scope: 'owned_lifecycle_observations', counts,
    conversions: stages.slice(1).map((toStage, index) => {
      const fromStage = stages[index];
      const denominator = counts[fromStage];
      const numerator = numerators[index];
      return {
        fromStage, toStage, numerator, denominator,
        rate: numerator === null || !denominator ? null : numerator / denominator,
      };
    }),
    title: privateMarker,
    accountId: subject,
  });
}

function apply(view, from, through) {
  fireEvent.change(view.getByLabelText('From (UTC)'), { target: { value: from } });
  fireEvent.change(view.getByLabelText('Through (UTC)'), { target: { value: through } });
  fireEvent.click(view.getByRole('button', { name: 'Apply period' }));
}

function milestone(view, label) {
  const milestones = within(view.getByRole('region', { name: 'Milestones' }));
  return within(milestones.getByText(label, { exact: true }).parentElement);
}

function conversion(view, label) {
  const section = within(view.getByRole('region', { name: 'Observed conversions' }));
  return within(section.getByRole('heading', { name: label }).closest('li'));
}

test('BR-ANA-001/002/003/006/007: the dashboard presents owned counts, scope and conversion cohorts by date', async () => {
  const { view, calls } = open(({ period }) => response(period), { path: '/app' });
  try {
    const nav = await view.findByRole('navigation', { name: 'Primary navigation' });
    fireEvent.click(within(nav).getByRole('link', { name: 'Analytics' }));
    await view.findByRole('region', { name: 'Milestones' });
    assert.equal(calls.length, 1);
    apply(view, '2026-02-02', '2026-02-01');
    assert.match(view.getByRole('alert').textContent, /chronological order/);
    assert.equal(calls.length, 1);

    apply(view, '2024-02-01', '2024-02-29');
    await view.findByRole('heading', { name: 'Feb 1, 2024 – Feb 29, 2024 UTC' });
    assert.deepEqual(calls[1].period, { from: '2024-02-01', to: '2024-03-01' });
    assert.ok(milestone(view, 'Recommendations detected').getByText('14'));
    assert.ok(milestone(view, 'Offers received').getByText('0'));
    assert.ok(milestone(view, 'Resumes validated').getByText('Unavailable'));
    assert.ok(milestone(view, 'Opportunities saved').getByText('Unavailable'));
    assert.ok(milestone(view, 'Offers accepted').getByText('Unavailable'));
    const rate = conversion(view, 'Applications submitted → Interviews');
    assert.ok(rate.getByText('25%'));
    assert.ok(rate.getByText('2'));
    assert.ok(rate.getByText('8'));
    assert.match(rate.getByRole('heading').closest('li').textContent, /Reached next stage 2.*Starting cohort 8/);
    assert.ok(conversion(view, 'Interviews → Offers received').getByText('0%'));
    assert.ok(view.getByText('Milestones recorded for your account during this period.'));
    for (const privateValue of [privateMarker, subject, sourceToken]) {
      assert.ok(!view.container.textContent.includes(privateValue));
    }
  } finally { view.unmount(); }
});

test('BR-ACC-001/002 and BR-ANA-006: anonymous access and denied reports expose no metrics', async () => {
  const anonymous = open(() => assert.fail('Analytics was requested anonymously'), { anonymous: true });
  try {
    await anonymous.view.findByRole('button', { name: 'Sign in securely' });
    assert.equal(anonymous.calls.length, 0);
    assert.equal(anonymous.view.queryByRole('heading', { name: 'Analytics' }), null);
  } finally { anonymous.view.unmount(); }

  for (const status of [401, 403]) {
    const { view } = open(({ period }, attempt) => attempt === 1
      ? response(period)
      : Response.json({ detail: privateMarker }, { status }));
    try {
      await view.findByRole('region', { name: 'Milestones' });
      apply(view, '2026-02-01', '2026-02-01');
      assert.equal(view.queryByRole('region', { name: 'Milestones' }), null);
      assert.match((await view.findByRole('alert')).textContent, /access is unavailable/);
      assert.equal(view.queryByRole('region', { name: 'Observed conversions' }), null);
      assert.ok(!view.container.textContent.includes(privateMarker));
    } finally { view.unmount(); }
  }
});

test('BR-ANA-002/003/007: a late response cannot overwrite a newer report and failures retry the same range', async () => {
  const stale = Promise.withResolvers();
  const { view, calls } = open(({ period }, attempt) => {
    if (attempt === 2) return stale.promise;
    if (attempt === 3) return Response.json({ detail: privateMarker }, { status: 503 });
    if (attempt === 4) return response(period, { ...countFixture, detected: 31 });
    return response(period);
  });
  try {
    await view.findByRole('region', { name: 'Milestones' });
    apply(view, '2026-03-01', '2026-03-02');
    await waitFor(() => assert.equal(calls.length, 2));
    assert.match(view.getByRole('status').textContent, /Loading/);
    apply(view, '2026-04-01', '2026-04-02');
    assert.match((await view.findByRole('alert')).textContent, /temporarily unavailable/);
    assert.equal(calls[1].signal.aborted, true);
    fireEvent.click(view.getByRole('button', { name: 'Try again' }));
    await view.findByRole('heading', { name: 'Apr 1, 2026 – Apr 2, 2026 UTC' });
    assert.deepEqual(calls[3].period, calls[2].period);
    await react.act(async () => {
      stale.resolve(response(calls[1].period, { ...countFixture, detected: 99 }));
      await stale.promise;
    });
    assert.ok(milestone(view, 'Recommendations detected').getByText('31'));
    assert.equal(view.queryByRole('heading', { name: /Mar 1, 2026/ }), null);
    assert.equal(view.queryByText('99'), null);
  } finally { view.unmount(); }
});

test('BR-ANA-002/003: an empty source stays unavailable and an invalid reporting period stays hidden', async () => {
  const empty = Object.fromEntries(stages.map(stage => [stage, null]));
  const { view } = open(({ period }, attempt) => attempt === 1
    ? response(period, empty)
    : response({ ...period, from: '2025-02-01' }));
  try {
    await view.findByText('No milestone counts are available for this period.');
    assert.ok(milestone(view, 'Interviews').getByText('Unavailable'));
    apply(view, '2026-02-02', '2026-02-02');
    assert.match((await view.findByRole('alert')).textContent, /temporarily unavailable/);
    assert.equal(view.queryByRole('region', { name: 'Milestones' }), null);
  } finally { view.unmount(); }
});
