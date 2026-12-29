// Real same-origin API calls in Chromium; no response mocks, cookies or
// persistent profile. The SPA acceptance suites run independently.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
export async function browserChecks(origin, tokens, path, id, stage) {
  const { chromium } = require('playwright');
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const browser = await chromium.launch({ headless: true });
  const outcomes = [];
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    const response = await page.goto(origin + '/api/v1' + path);
    assert.equal(response.status(), 401);
    outcomes.push('anonymous denied');
    for (const who of ['alice', 'admin', 'bob', 'reader', 'other']) {
      const result = await page.evaluate(
        async ({ token, path, id }) => {
          const r = await fetch('/api/v1' + path, { headers: { Authorization: 'Bearer ' + token } });
          const body = await r.json();
          return {
            status: r.status,
            private: Array.isArray(body) && body.some((row) => row.id === id),
            cache: r.headers.get('cache-control'),
          };
        },
        { token: tokens[who], path, id },
      );
      assert.equal(result.status, who === 'other' ? 404 : 200);
      assert.equal(result.private, stage !== 'CRB' && ['alice', 'admin'].includes(who));
      if (result.status === 200) assert.match(result.cache, /no-store/);
      outcomes.push(who + ' privacy');
    }
    const status = await page.evaluate(
      async (token) =>
        (
          await fetch('/api/v1/attendance', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: '{}',
          })
        ).status,
      tokens.reader,
    );
    assert.equal(status, 403);
    outcomes.push('read-only attendance denied');
    const panel = await notesPanel(context, origin, path, tokens, stage);
    const history = await notesPanel(
      context,
      origin,
      '/profile-notes?ownerType=CANDIDATE&ownerId=sample',
      tokens,
      stage,
      true,
    );
    await context.close();
    return { stage, version: browser.version(), outcomes, panel, history };
  } finally {
    await browser.close();
  }
}
// Bundle the actual React component and API module, with the same relative
// base as Vite. A fresh tab loads a live API origin. No response is stubbed.
let ui;
async function notesPanel(context, origin, path, tokens, stage, historical = false) {
  ui ??= (
    await require('esbuild').build({
      stdin: {
        resolveDir: new URL('../../../', import.meta.url).pathname,
        loader: 'tsx',
        contents: `
      import {createRoot} from 'react-dom/client';
      import {ProfileNotesList} from './src/app/components/profile-notes/ProfileNotesList';
      const host = document.createElement('main');
      document.body.replaceChildren(host);
      createRoot(host).render(<ProfileNotesList ownerType={new URLSearchParams(location.search).get('ownerType')} ownerId={new URLSearchParams(location.search).get('ownerId')} canWrite={false}/>);
    `,
      },
      define: {
        'import.meta.env': JSON.stringify({ VITE_API_URL: '/api/v1' }),
        'process.env.NODE_ENV': '"production"',
      },
      bundle: true,
      write: false,
      platform: 'browser',
      jsx: 'automatic',
      minify: true,
    })
  ).outputFiles[0].text;
  const panel = [];
  for (const who of ['alice', 'admin', 'bob', 'reader']) {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 100)));
    try {
      await page.goto(origin + '/api/v1' + path);
      await page.evaluate((token) => localStorage.setItem('access_token', token), tokens[who]);
      const result = page.waitForResponse((res) => res.url() === origin + '/api/v1' + path, {
        timeout: 8000,
      });
      const reminders = page
        .waitForResponse((res) => res.url().includes('/profile-notes/reminders?'), { timeout: 8000 })
        .catch(() => null);
      await page.addScriptTag({ content: ui });
      assert.equal((await result).status(), 200);
      await page.getByText(historical ? 'public' : 'ordinary', { exact: true }).waitFor({ timeout: 5000 });
      const expected = (historical || stage !== 'CRB') && ['alice', 'admin'].includes(who);
      assert.equal(await page.getByTestId('note-private-badge').count(), expected ? 1 : 0);
      assert.equal(
        await page.getByText(historical ? 'private' : 'edited', { exact: true }).count(),
        expected ? 1 : 0,
      );
      if (historical) assert.equal(await page.getByTestId('note-stage-badge').count(), expected ? 2 : 1);
      assert.equal(await page.getByText('Delete', { exact: true }).count(), 0);
      const response = await reminders;
      assert.equal(response?.status(), stage === 'CRB' ? 404 : 200);
      if (stage !== 'CRB') {
        assert.match(response.headers()['cache-control'], /no-store/);
        const alerts = await response.json();
        const permitted = !historical && stage === 'RESUMED' && ['alice', 'admin'].includes(who);
        assert.equal(alerts.length, permitted ? 1 : 0);
        assert.ok(alerts.every((r) => !r.canManage && !r.canComplete));
        if (permitted) await page.getByTestId('note-reminder-row').waitFor({ timeout: 5000 });
      }
      assert.deepEqual(errors, []);
      panel.push(who);
    } catch (e) {
      throw Error(
        'ProfileNotesList ' + stage + ' ' + who + ' ' + errors.join(',') + ' ' + e.message.slice(0, 180),
      );
    } finally {
      await page.evaluate(() => localStorage.clear()).catch(() => {});
      await page.close();
    }
  }
  return { readOnly: panel, reminders: stage === 'CRB' ? 'unmounted' : 'read-only', attachments: 'withheld' };
}
