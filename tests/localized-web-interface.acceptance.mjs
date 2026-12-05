import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const web = new URL('../../apps/web/', import.meta.url);
const requireWeb = createRequire(new URL('package.json', web));
const load = name => import(pathToFileURL(requireWeb.resolve(name)).href);

let vite, dom, react, render, fireEvent, cleanup, MemoryRouter;
let I18nProvider, LanguageSelector, OverviewPage;

before(async () => {
  const { JSDOM } = await load('jsdom');
  dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', {
    url: 'http://localhost/app',
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: dom.window.navigator,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: dom.window.localStorage,
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  react = requireWeb('react');
  ({ render, fireEvent, cleanup } = requireWeb('@testing-library/react'));
  ({ MemoryRouter } = requireWeb('react-router-dom'));
  const { createServer } = await load('vite');
  vite = await createServer({
    root: fileURLToPath(web),
    configFile: false,
    esbuild: { jsx: 'automatic' },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, ws: false },
    appType: 'custom',
  });
  ({ I18nProvider, LanguageSelector } = await vite.ssrLoadModule('/src/i18n/i18n.tsx'));
  ({ OverviewPage } = await vite.ssrLoadModule('/src/app/pages.tsx'));
});

after(async () => {
  cleanup?.();
  await vite?.close();
  dom?.window.close();
});

function open() {
  return render(
    react.createElement(
      I18nProvider,
      null,
      react.createElement(
        MemoryRouter,
        null,
        react.createElement(LanguageSelector),
        react.createElement(OverviewPage),
      ),
    ),
  );
}

test('BR-ACC-006: French selection translates product text and persists in the browser', () => {
  localStorage.clear();
  const first = open();
  assert.ok(first.getByRole('heading', { name: 'Welcome to your career workspace.' }));

  fireEvent.change(first.getByRole('combobox', { name: 'Language' }), {
    target: { value: 'fr' },
  });

  assert.ok(first.getByRole('heading', { name: 'Bienvenue dans votre espace carrière.' }));
  assert.ok(first.getByRole('heading', { name: 'Construire votre profil' }));
  assert.equal(document.documentElement.lang, 'fr');
  assert.equal(localStorage.getItem('careeros.locale'), 'fr');

  first.unmount();
  const restored = open();
  assert.ok(restored.getByRole('heading', { name: 'Bienvenue dans votre espace carrière.' }));
  assert.equal(restored.getByRole('combobox', { name: 'Langue' }).value, 'fr');
});
