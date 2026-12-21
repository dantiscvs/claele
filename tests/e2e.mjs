// End-to-end test of the Claele page flow with ElevenLabs stubbed out.
//   login.html -> index.html -> memories loaded into past_memories -> talk -> end
//
// Usage: node tests/e2e.mjs
//   Mock mode (default): Supabase is answered by page.route stubs.
//   Real mode: CLAELE_E2E_EMAIL / CLAELE_E2E_PASSWORD of an approved test account;
//   expected memory text can be given in CLAELE_E2E_EXPECT_MEMORY.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REAL = !!process.env.CLAELE_E2E_EMAIL;
const sbUrl = fs.readFileSync(path.join(root, 'login.html'), 'utf8').match(/const SB_URL = '([^']+)'/)[1];
const sbHost = new URL(sbUrl.startsWith('http') ? sbUrl : 'https://placeholder.invalid').host;

const types = { '.html': 'text/html', '.js': 'text/javascript', '.glb': 'model/gltf-binary', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

const USER = '11111111-2222-3333-4444-555555555555';
const MOCK_MEMORIES = [
  { memory: 'Newest memory: likes walking by the sea', created_at: '2026-12-20T10:00:00Z' },
  { memory: 'Older memory: works on a voice companion', created_at: '2026-12-01T10:00:00Z' },
];

// Replaces the ElevenLabs IIFE bundle with a stub that records the session config.
const ELEVEN_STUB = `
window.__eleven = { started: null, ended: false };
window.ElevenLabsClient = { Conversation: { startSession: async (cfg) => {
  window.__eleven.started = { agentId: cfg.agentId, dynamicVariables: cfg.dynamicVariables, userId: cfg.userId };
  setTimeout(() => {
    cfg.onConnect && cfg.onConnect({ conversationId: 'conv_test_1' });
    cfg.onModeChange && cfg.onModeChange({ mode: 'speaking' });
    cfg.onAudioAlignmentPlayback && cfg.onAudioAlignmentPlayback({ alignment: { chars: ['h','i'], char_start_times_ms: [0, 80], char_durations_ms: [80, 80] } });
    cfg.onModeChange && cfg.onModeChange({ mode: 'listening' });
  }, 50);
  return { getId: () => 'conv_test_1', endSession: async () => { window.__eleven.ended = true; },
           getOutputByteFrequencyData: () => new Uint8Array(64), getInputByteFrequencyData: () => new Uint8Array(64),
           getOutputVolume: () => 0, getInputVolume: () => 0 };
} } };`;

const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const context = await browser.newContext({ permissions: ['microphone'] });
const page = await context.newPage();
const external = [];
page.on('request', (r) => { const u = new URL(r.url()); if (/n8n/.test(u.host)) external.push(r.url()); });
page.on('pageerror', (e) => console.log('pageerror:', e.message));

// Optional offline mirror for cdn.jsdelivr.net (sandboxes without CDN access):
// CLAELE_E2E_NODE_MODULES=/path/to/node_modules with @supabase/supabase-js and three installed.
if (process.env.CLAELE_E2E_NODE_MODULES) {
  const nm = process.env.CLAELE_E2E_NODE_MODULES;
  await page.route('https://cdn.jsdelivr.net/npm/**', (route) => {
    const m = new URL(route.request().url()).pathname.match(/^\/npm\/((?:@[^/]+\/)?[^@/]+)@[^/]+\/(.*)$/);
    const file = m && path.join(nm, m[1], m[2]);
    if (!file || !fs.existsSync(file)) return route.continue();
    route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(file) });
  });
}

await page.route('**/@elevenlabs/client@*/**', (route) => route.fulfill({ contentType: 'text/javascript', body: ELEVEN_STUB }));

if (!REAL) {
  await page.route(`https://${sbHost}/**`, async (route) => {
    const u = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (u.pathname === '/auth/v1/token') {
      return json({ access_token: 'mock-access', refresh_token: 'mock-refresh', token_type: 'bearer', expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: USER, aud: 'authenticated', email: 'test@example.com' } });
    }
    if (u.pathname === '/rest/v1/profiles') return json([{ name: 'Tester', user_context: 'Mock context', approved: true }]);
    if (u.pathname === '/rest/v1/memories') {
      const ok = u.searchParams.get('order') === 'created_at.desc' && u.searchParams.get('limit') === '30';
      return json(ok ? MOCK_MEMORIES : []);
    }
    return json({ error: 'unexpected ' + u.pathname }, 404);
  });
}

await page.goto(`${base}/login.html`);
await page.fill('#email', REAL ? process.env.CLAELE_E2E_EMAIL : 'test@example.com');
await page.fill('#password', REAL ? process.env.CLAELE_E2E_PASSWORD : 'secret');
await page.click('#btn');
await page.waitForURL('**/index.html', { timeout: 15000 });
check('login redirects to index.html', true);

await page.waitForFunction(() => window.claeleCall, null, { timeout: 15000 });
const call = await page.evaluate(() => window.claeleCall);
const pm = call.dynamicVariables.past_memories;
if (REAL) {
  const expect = process.env.CLAELE_E2E_EXPECT_MEMORY;
  check('past_memories loaded from Supabase', pm.length > 0 && (!expect || pm.includes(expect)), `(${pm.split('\n').length} lines)`);
} else {
  check('past_memories newest first', pm === '- Newest memory: likes walking by the sea\n- Older memory: works on a voice companion', JSON.stringify(pm));
  check('user_name / user_context passed', call.dynamicVariables.user_name === 'Tester' && call.dynamicVariables.user_context === 'Mock context');
}
check('user_id dynamic variable set', /^[0-9a-f-]{36}$/.test(call.dynamicVariables.user_id) && call.userId === call.dynamicVariables.user_id);
check('agent id unchanged', call.agentId === 'agent_4001kyds411mf0ht9ahcn81rc5bt');

await page.waitForFunction(() => !document.getElementById('talk-btn').disabled, null, { timeout: 15000 });
await page.click('#talk-btn');
await page.waitForFunction(() => window.__eleven.started && document.getElementById('talk-btn').textContent === 'End conversation', null, { timeout: 10000 });
const started = await page.evaluate(() => window.__eleven.started);
check('conversation started with the four dynamic variables',
  ['past_memories', 'user_name', 'user_context', 'user_id'].every((k) => k in started.dynamicVariables));
await page.waitForFunction(() => document.getElementById('call-status').textContent === 'Listening', null, { timeout: 5000 });
check('mode changes reach the UI', true);

await page.click('#talk-btn');
await page.waitForFunction(() => window.__eleven.ended && document.getElementById('talk-btn').textContent === 'Talk to Claele', null, { timeout: 5000 });
check('conversation ends cleanly', true);
check('no requests to n8n', external.length === 0, external.join(' '));

await browser.close();
server.close();
const failed = results.filter((r) => !r).length;
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
