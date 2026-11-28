import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const web = new URL('../../apps/web/', import.meta.url);
const requireWeb = createRequire(new URL('package.json', web));
const load = (name) => import(pathToFileURL(requireWeb.resolve(name)).href);
const id = (number) => '12345678-0000-4000-8000-' + String(number).padStart(12, '0');
const pins = {
  recommendationId: id(1), evaluationId: id(2), groupId: id(3),
  opportunityVersionId: id(4), profileSnapshotId: id(5), criteriaVersionId: id(6),
};
const digest = (number) => (number === 1 ? 'a' : 'b').repeat(64);
const version = (number) => ({
  resumeId: pins.recommendationId, version: number,
  recommendation: { pins, missingRequirements: [] },
  artifacts: [{ format: 'pdf', sha256: digest(number) }],
});
const reportId = (number) => ({
  resumeId: pins.recommendationId, version: number, format: 'pdf',
  artifactSha256: digest(number), extractorVersion: 'text-v1',
});
const structure = (number) => ({
  ...reportId(number), status: 'evaluated', rubricVersion: 'structure-v1',
  scoreScope: 'careeros_document_structure', technicalScore: number === 1 ? 75 : 100,
  checks: [{
    ruleId: 'experience_dates', label: 'Recognizable experience dates',
    status: 'needs_attention', line: 3, correction: 'Include a four-digit year.',
  }],
});
const relevance = (number) => ({
  ...reportId(number), status: 'evaluated', relevanceVersion: 'mentions-v1',
  opportunityGroupId: pins.groupId, opportunityVersionId: pins.opportunityVersionId,
  requirementExtractorVersion: 'requirements-v1', requirementsStatus: 'partial',
  requirementsSha256: 'c'.repeat(64), limitation: 'Employers decide eligibility and interview outcomes.',
  findings: [{
    ruleId: 'source_term_mention', status: 'mentioned',
    requirement: {
      requirementId: id(10), description: 'Python',
      evidence: ['Maintain synthetic Python services.'],
    },
    resumeEvidence: { line: 2, matchedText: 'Python', excerpt: 'Designed Python tools.' },
    correction: null,
  }],
  qualificationAssessment: {
    status: 'evaluated', evaluationId: pins.evaluationId, profileSnapshotId: pins.profileSnapshotId,
    findings: [{
      requirementId: id(11), statement: 'At least two years of Python experience.',
      unit: 'experience_months', required: 24, confirmed: 12, factId: id(21),
      status: 'not_met', severity: 'error',
    }, {
      requirementId: id(12), statement: 'Professional English at CEFR B2.',
      unit: 'cefr', required: 'B2', confirmed: null, factId: null,
      status: 'unknown', severity: 'warning',
    }],
  },
});

let vite, dom, react, render, fireEvent, within, createMemoryRouter, RouterProvider;
let routes, AuthProvider, ResumeContext, HttpResumes, AtsContext, HttpAts;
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
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, ws: false }, appType: 'custom',
  });
  ({ routes } = await vite.ssrLoadModule('/src/app/router.tsx'));
  ({ AuthProvider } = await vite.ssrLoadModule('/src/auth/auth-provider.tsx'));
  ({ ResumeContext, HttpResumes } = await vite.ssrLoadModule('/src/resume/resume-client.ts'));
  ({ AtsContext, HttpAts } = await vite.ssrLoadModule('/src/resume/ats-client.ts'));
});

after(async () => {
  await vite?.close();
  dom?.window.close();
});

function open({ getStructure = structure, getRelevance = relevance } = {}) {
  const calls = [];
  const session = {
    restore: async () => ({ user: { subject: 'synthetic-owner', displayName: 'Synthetic Owner' } }),
    onSessionChanged: () => () => {},
    getAccessToken: async () => 'synthetic-token',
  };
  const fetchPort = async (url, options) => {
    const request = new Request(url, options);
    const { hostname, pathname, searchParams } = new URL(request.url);
    assert.equal(request.headers.get('authorization'), 'Bearer synthetic-token');
    assert.equal(request.redirect, 'error');
    if (pathname === '/v1/recommendation-resumes') {
      assert.equal(request.method, 'POST');
      assert.deepEqual(await request.json(), pins);
      assert.match(request.headers.get('Idempotency-Key') ?? '', /^[a-f0-9-]{36}$/);
      assert.notEqual(request.headers.get('Idempotency-Key'), pins.evaluationId);
      calls.push('regenerate');
      return Response.json(version(2), { status: 201 });
    }
    const [, resumeId, rawVersion, resource] = pathname.match(
      /^\/v1\/resumes\/([^/]+)\/versions\/(\d+)\/(.+)$/,
    );
    assert.equal(resumeId, pins.recommendationId);
    const number = Number(rawVersion);
    calls.push(resource + '/' + rawVersion);
    if (hostname === 'ats.example.invalid') {
      assert.equal(request.cache, 'no-store');
      if (resource === 'artifacts/pdf/structure') return Response.json(getStructure(number));
      assert.equal(resource, 'artifacts/pdf/relevance');
      assert.equal(searchParams.get('opportunityGroupId'), pins.groupId);
      assert.equal(searchParams.get('opportunityVersionId'), pins.opportunityVersionId);
      const result = getRelevance(number);
      return result instanceof Response ? result : Response.json(result);
    }
    assert.equal(hostname, 'resume.example.invalid');
    if (resource === 'review') return Response.json({
      version: version(number), current: true,
      approval: number === 1 ? { approvedAt: '2026-11-12T09:00:00Z' } : null,
      eligibleForPackage: number === 1,
    });
    assert.equal(resource, 'artifacts/pdf');
    return new Response('%PDF-1.4', { headers: { 'Content-Type': 'application/pdf' } });
  };
  const resumes = new HttpResumes('https://resume.example.invalid', session, fetchPort);
  const ats = new HttpAts('https://ats.example.invalid', session, fetchPort);
  const router = createMemoryRouter(routes, {
    initialEntries: ['/app/resumes/' + pins.recommendationId + '/1'],
  });
  const view = render(react.createElement(AuthProvider, { sessionPort: session },
    react.createElement(ResumeContext.Provider, { value: resumes },
      react.createElement(AtsContext.Provider, { value: ats },
        react.createElement(RouterProvider, { router })))));
  return {
    view, calls,
    check: async () => {
      const panel = await view.findByRole('region', { name: 'ATS assessment' });
      fireEvent.click(within(panel).getByRole('button', { name: 'Run ATS checks' }));
      return within(panel);
    },
  };
}

test('V1-033 shows technical findings, wording and confirmed eligibility evidence for the preview', async () => {
  const { view, calls, check } = open();
  try {
    assert.ok(await view.findByTitle('Resume PDF preview'));
    assert.ok(!calls.some((call) => call.endsWith('/structure/1')));
    const panel = await check();
    await panel.findByText('75/100 CareerOS technical score');
    for (const heading of ['Document structure', 'Offer wording', 'Qualifications against the offer']) {
      assert.ok(panel.getByRole('heading', { name: heading }));
    }
    for (const evidence of ['Extracted line 3', 'Include a four-digit year.',
      'Maintain synthetic Python services.', 'Designed Python tools.', 'Eligibility error',
      'Required 24 months of experience.', 'Profile confirms 12 months of experience.',
      'This shortfall may affect eligibility.', 'Warning', 'Required CEFR B2',
      'Profile value needs confirmation.']) {
      assert.ok(panel.getByText(evidence, { exact: false }));
    }
    assert.ok(panel.getByText(/Employers decide eligibility/));
    assert.ok(calls.includes('artifacts/pdf/structure/1'));
    assert.ok(calls.includes('artifacts/pdf/relevance/1'));
  } finally {
    view.unmount();
  }
});

test('V1-033 regenerates an approved PDF without carrying forward its report or approval', async () => {
  const { view, calls, check } = open();
  try {
    const old = await check();
    await old.findByText('75/100 CareerOS technical score');
    assert.ok(view.getByText('This version is approved for a package.'));
    fireEvent.click(view.getByRole('button', { name: 'Regenerate resume' }));
    await view.findByRole('heading', { name: 'Review resume version 2' });
    assert.equal(view.queryByText('75/100 CareerOS technical score'), null);
    assert.equal(view.queryByText('This version is approved for a package.'), null);
    assert.equal(view.getByRole('button', { name: 'Approve this version' }).disabled, true);
    assert.equal(calls.filter((call) => call === 'regenerate').length, 1);
    assert.ok(!calls.includes('artifacts/pdf/relevance/2'));
    const fresh = await check();
    assert.ok(await fresh.findByText('100/100 CareerOS technical score'));
    assert.ok(calls.includes('artifacts/pdf/relevance/2'));
  } finally {
    view.unmount();
  }
});

test('V1-033 keeps the PDF accessible and discards mismatched report evidence', async () => {
  const { view, check } = open({
    getStructure: (number) => ({ ...structure(number), artifactSha256: digest(2) }),
    getRelevance: (number) => ({
      ...relevance(number), opportunityVersionId: id(99),
    }),
  });
  try {
    const panel = await check();
    assert.equal((await panel.findAllByRole('alert')).length, 2);
    assert.ok(view.getByTitle('Resume PDF preview'));
    assert.equal(panel.queryByText('75/100 CareerOS technical score'), null);
    assert.equal(panel.queryByText('Eligibility error'), null);
    assert.equal(panel.queryByText('Maintain synthetic Python services.'), null);
    assert.ok(panel.getByRole('button', { name: 'Run ATS checks again' }));
  } finally {
    view.unmount();
  }
});

test('V1-033 shows an inconclusive structure and withholds stale qualification findings', async () => {
  const { view, check } = open({
    getStructure: (number) => ({
      ...reportId(number), status: 'inconclusive', rubricVersion: 'structure-v1', reason: 'no_text',
    }),
    getRelevance: (number) => {
      const result = relevance(number);
      result.qualificationAssessment.profileSnapshotId = id(99);
      return result;
    },
  });
  try {
    const panel = await check();
    assert.ok(await panel.findByText(/Inconclusive. No text could be extracted/));
    assert.ok(panel.getByText('Maintain synthetic Python services.'));
    assert.ok(panel.getByText(/check qualifications against current profile facts/));
    assert.equal(panel.queryByText('Eligibility error'), null);
    assert.ok(view.getByTitle('Resume PDF preview'));
  } finally {
    view.unmount();
  }
});
