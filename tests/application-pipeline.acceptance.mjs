import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const web = new URL('../../apps/web/', import.meta.url);
const requireWeb = createRequire(new URL('package.json', web));
const load = (name) => import(pathToFileURL(requireWeb.resolve(name)).href);
const id = (value) => '12345678-0000-4000-8000-' + String(value).padStart(12, '0');
const pinned = id(4);
const group = id(3);
const resumeId = id(1);
const appId = id(9);
const receiptId = id(12);
const time = '2026-11-15T09:00:00Z';
const pdf = 'a'.repeat(64);
const item = (applicationId, opportunityVersionId, status = 'draft') => ({
  applicationId, opportunityVersionId, opportunityGroupId: group, status,
  separateApplicationConfirmed: false, createdAt: time,
});
const page = (items = [], nextCursor = null) => ({ items, page: { nextCursor } });
const pkg = { opportunityVersionId: pinned, resumeId, resumeVersion: 1, pdfSha256: pdf };
const path = '/v1/applications';
const draft = item(appId, pinned);

let vite, dom, react, render, fireEvent, within, createMemoryRouter, RouterProvider;
let routes, AuthProvider, ApplicationContext, HttpApplications, JobsContext, HttpJobs, ResumeContext, HttpResumes;
before(async () => {
  const { JSDOM } = await load('jsdom');
  dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { url: 'http://localhost/app' });
  globalThis.window = dom.window;
  globalThis.document = window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  react = requireWeb('react');
  const testingLibrary = requireWeb('@testing-library/react');
  testingLibrary.configure({ asyncUtilTimeout: 10000 });
  ({ render, fireEvent, within } = testingLibrary);
  ({ createMemoryRouter, RouterProvider } = requireWeb('react-router-dom'));
  const { createServer } = await load('vite');
  vite = await createServer({
    root: fileURLToPath(web), configFile: false, esbuild: { jsx: 'automatic' },
    optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false }, appType: 'custom',
  });
  ({ routes } = await vite.ssrLoadModule('/src/app/router.tsx'));
  ({ AuthProvider } = await vite.ssrLoadModule('/src/auth/auth-provider.tsx'));
  ({ ApplicationContext, HttpApplications } = await vite.ssrLoadModule('/src/application/application-client.ts'));
  ({ JobsContext } = await vite.ssrLoadModule('/src/jobs/jobs-context.ts'));
  ({ HttpJobs } = await vite.ssrLoadModule('/src/jobs/jobs-http.ts'));
  ({ ResumeContext, HttpResumes } = await vite.ssrLoadModule('/src/resume/resume-client.ts'));
});
after(async () => {
  await vite?.close();
  dom?.window.close();
});

function open(initial, applicationApi, { anonymous = false } = {}) {
  const requests = [];
  const resumeVersion = {
    resumeId, version: 1, artifacts: [{ format: 'pdf', sha256: pdf }],
    recommendation: {
      pins: { recommendationId: resumeId, evaluationId: id(2), groupId: group,
        opportunityVersionId: pinned, profileSnapshotId: id(5), criteriaVersionId: id(6) },
      missingRequirements: [],
    },
  };
  const session = {
    restore: async () => anonymous ? null : { user: { subject: id(8), displayName: 'Synthetic Owner' } },
    onSessionChanged: () => () => {}, getAccessToken: async () => 'fixture-user',
  };
  const fetchPort = async (url, options) => {
    const request = new Request(url, options);
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-user');
    assert.equal(request.redirect, 'error');
    const { hostname, pathname, searchParams } = new URL(request.url);
    if (hostname === 'jobs.example.invalid') {
      const offer = pathname.split('/').at(-1);
      return Response.json({
        opportunityId: offer, groupId: group, version: 1,
        title: offer === pinned ? 'Software Engineer' : 'Systems Engineer',
        employer: 'Example Labs', location: null, status: 'active', sourceAccess: 'full_text',
        description: 'Synthetic posting.', source: { kind: 'manual', reference: 'fixture', capturedAt: time },
        evidence: { statedFields: [], inferredFields: [], unknownFields: [] },
      });
    }
    if (hostname === 'resume.example.invalid') {
      if (pathname.endsWith('/artifacts/pdf')) return new Response('%PDF-1.4', { headers: { 'Content-Type': 'application/pdf' } });
      assert.equal(pathname, '/v1/resumes/' + resumeId + '/versions/1/review');
      return Response.json({ version: resumeVersion, current: true, eligibleForPackage: true, approval: { approvedAt: time } });
    }
    assert.equal(hostname, 'app.example.invalid');
    assert.equal(request.cache, 'no-store');
    const body = request.method === 'POST' ? await request.json() : null;
    const key = request.headers.get('Idempotency-Key');
    if (body) assert.match(key ?? '', /^[a-f0-9-]{36}$/);
    const call = { pathname, searchParams, body, key, method: request.method };
    requests.push(call);
    return applicationApi(call);
  };
  const applications = new HttpApplications('https://app.example.invalid', session, fetchPort);
  const jobs = new HttpJobs('https://jobs.example.invalid', 'https://matching.example.invalid', session, fetchPort);
  const resumes = new HttpResumes('https://resume.example.invalid', session, fetchPort);
  const router = createMemoryRouter(routes, { initialEntries: [initial] });
  const view = render(react.createElement(AuthProvider, { sessionPort: session },
    react.createElement(ApplicationContext.Provider, { value: applications },
      react.createElement(JobsContext.Provider, { value: jobs },
        react.createElement(ResumeContext.Provider, { value: resumes },
          react.createElement(RouterProvider, { router }))))));
  return { view, router, requests };
}

test('BR-ACC-001/002 and BR-APP-011: the protected pipeline shows owned pages and hides denied data', async () => {
  const older = item(id(10), id(7), 'interview');
  const api = ({ searchParams, pathname }) => {
    assert.equal(pathname, path);
    return Response.json(searchParams.has('cursor') ? page([older]) : page([draft], appId));
  };
  const { view, requests } = open('/app/applications', api);
  try {
    const first = await view.findByRole('link', { name: 'Software Engineer · Example Labs' });
    assert.equal(first.getAttribute('href'), '/app/applications/' + appId);
    assert.ok(view.getByText('Draft'));
    fireEvent.click(view.getByRole('button', { name: 'Next page' }));
    await view.findByText('Interview');
    assert.ok(view.queryByText('Draft') === null);
    assert.equal(requests[1].searchParams.get('cursor'), appId);
  } finally { view.unmount(); }

  const denied = open('/app/applications', () => Response.json({ detail: 'unowned fixture text' }, { status: 403 }));
  try {
    await denied.view.findByRole('alert');
    assert.ok(denied.view.queryByText('unowned fixture text') === null);
    assert.ok(denied.view.queryByRole('list', { name: 'Application pipeline' }) === null);
  } finally { denied.view.unmount(); }

  const anonymous = open('/app/applications', api, { anonymous: true });
  try {
    await anonymous.view.findByRole('button', { name: 'Sign in securely' });
    assert.equal(anonymous.requests.length, 0);
  } finally { anonymous.view.unmount(); }
});

test('BR-APP-001/002/004/010/011: a pinned PDF is explicitly approved before declared submission', async () => {
  let application = draft;
  let receipt;
  let approvalAttempts = 0;
  const changes = [];
  const { view, requests } = open('/app/resumes/' + resumeId + '/1', ({ pathname, body, searchParams }) => {
    if (pathname === path && !body) {
      assert.equal(searchParams.get('opportunityVersionId'), pinned);
      return Response.json(page());
    }
    if (pathname === path) {
      assert.equal(body.opportunityVersionId, pinned);
      if (!body.confirmSeparateApplication) return Response.json({ code: 'ACTIVE_APPLICATION_EXISTS' }, { status: 409 });
      application = { ...application, separateApplicationConfirmed: true };
      return Response.json(application, { status: 201 });
    }
    if (pathname === path + '/' + appId) return Response.json(application);
    if (pathname.endsWith('/approvals') && body) {
      assert.deepEqual(body, { approved: true, package: pkg });
      if (++approvalAttempts === 1) return Response.json({}, { status: 503 });
      application = { ...application, status: 'ready_for_approval' };
      receipt = { approvalId: receiptId, applicationId: appId, package: pkg, approvedAt: time, approvedBy: id(8) };
      return Response.json(receipt, { status: 201 });
    }
    if (pathname.endsWith('/approvals/' + receiptId)) return Response.json(receipt);
    if (pathname.endsWith('/history')) return Response.json(page(changes));
    assert.equal(pathname, path + '/' + appId + '/transitions');
    assert.deepEqual(body, { kind: 'transition', status: 'submitted', confirmSubmitted: true });
    changes.push(statusEvent(1, application.status, body));
    application = { ...application, status: 'submitted' };
    return Response.json(changes.at(-1), { status: 201 });
  });
  try {
    fireEvent.click(await view.findByRole('link', { name: 'Use this PDF in an application' }));
    fireEvent.click(await view.findByRole('button', { name: 'Create application draft' }));
    await view.findByText('An active application already exists for this opportunity.');
    assert.equal(view.getByRole('button', { name: 'Create application draft' }).disabled, true);
    fireEvent.click(view.getByLabelText('I want a separate application for this opportunity'));
    fireEvent.click(view.getByRole('button', { name: 'Create application draft' }));
    const packagePanel = within(await view.findByRole('region', { name: 'Application package' }));
    const approve = await packagePanel.findByRole('button', { name: 'Approve application package' });
    assert.equal(approve.disabled, true);
    assert.ok(view.getByText('Draft'));
    fireEvent.click(packagePanel.getByRole('checkbox'));
    fireEvent.click(approve);
    await packagePanel.findByRole('alert');
    fireEvent.click(packagePanel.getByRole('button', { name: 'Approve application package' }));
    await view.findByText('Package approval recorded.');
    assert.equal(approvalAttempts, 2);
    const approvals = requests.filter((entry) => entry.method === 'POST' && entry.pathname.endsWith('/approvals'));
    assert.equal(approvals[0].key, approvals[1].key);
    assert.equal(changes.length, 0);

    const history = within(await view.findByRole('region', { name: 'Status history' }));
    fireEvent.change(await history.findByLabelText('New status'), { target: { value: 'submitted' } });
    assert.equal(history.getByRole('button', { name: 'Save status' }).disabled, true);
    fireEvent.click(history.getByLabelText('I confirm I already submitted this application to the employer'));
    fireEvent.click(history.getByRole('button', { name: 'Save status' }));
    await view.findByText('Ready for approval → Submitted');
    assert.equal(changes.length, 1);
  } finally { view.unmount(); }
});

function statusEvent(position, previousStatus, body) {
  return {
    applicationId: appId, transitionId: id(100 + position), kind: body.kind,
    phase: body.kind === 'reopen' ? 2 : 1, position, previousStatus, status: body.status ?? 'draft',
    reportedAt: time, reportedBy: id(8), source: 'manual', note: body.note ?? null,
    correctsTransitionId: body.correctsTransitionId ?? null,
  };
}

test('BR-APP-003/005/009: correction and reopening preserve recorded history', async () => {
  let application = { ...draft, status: 'interview' };
  const changes = [statusEvent(1, 'submitted', { kind: 'transition', status: 'interview', note: 'Initial report' })];
  const { view } = open('/app/applications/' + appId, ({ pathname, body }) => {
    if (pathname === path + '/' + appId) return Response.json(application);
    if (pathname.endsWith('/history')) return Response.json(page(changes));
    assert.equal(pathname, path + '/' + appId + '/transitions');
    if (changes.length === 1) assert.deepEqual(body, { kind: 'correction', status: 'withdrawn', correctsTransitionId: id(101), note: 'Corrected report' });
    else assert.deepEqual(body, { kind: 'reopen' });
    const event = statusEvent(changes.length + 1, application.status, body);
    changes.push(event);
    application = { ...application, status: event.status };
    return Response.json(event, { status: 201 });
  });
  try {
    const history = within(await view.findByRole('region', { name: 'Status history' }));
    fireEvent.change(await history.findByLabelText('Action'), { target: { value: 'correction' } });
    fireEvent.change(history.getByLabelText('New status'), { target: { value: 'withdrawn' } });
    fireEvent.change(history.getByLabelText('Note (optional)'), { target: { value: 'Corrected report' } });
    fireEvent.click(history.getByRole('button', { name: 'Save status' }));
    await view.findByText('Correction · Interview → Withdrawn');
    assert.ok(view.getByText('Initial report'));
    const current = within(view.getByRole('region', { name: 'Status history' }));
    assert.equal(current.getByRole('button', { name: 'Reopen application' }).disabled, true);
    fireEvent.click(current.getByLabelText('I confirm reopening this application as a new draft'));
    fireEvent.click(current.getByRole('button', { name: 'Reopen application' }));
    await view.findByText('Reopened · Withdrawn → Draft');
    assert.ok(view.getByText('Corrected report'));
    assert.match(view.getByText(/Phase 2/).textContent, /Phase 2/);
  } finally { view.unmount(); }
});
