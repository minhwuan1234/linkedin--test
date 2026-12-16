'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

test('keyword searches wait in FIFO order and expose their queue position', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fscout-queue-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const profileUrl = 'https://www.linkedin.com/in/jane-doe/';
  fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({
    searchRequests: [{ id: 'search_seed', keyword: 'animation', status: 'done', createdAt: Date.now() - 60000,
      scanJobId: 'job_seed', companies: [{ url: 'https://www.linkedin.com/company/animation-jobs/', name: 'Animation Jobs', suggestedCompanies: [],
        contact: { status: 'found', name: 'Jane Doe', url: profileUrl } }] }],
    companySearches: [],
    jobs: [{ id: 'job_seed', status: 'done', items: [{ url: profileUrl, status: 'done', result: { name: 'Jane Doe', headline: 'Founder and CEO', about: 'Studio founder', experience: [{ title: 'CEO', company: 'Animation Jobs' }] } }] }],
    worker: {}
  }));
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, DATABASE_URL: '', API_KEY: 'test-api-key', WORKER_KEY: 'test-worker-key', APOLLO_API_KEY: '' },
    stdio: 'ignore'
  });
  t.after(() => child.kill('SIGTERM'));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + '/health')).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
    if (i === 99) throw new Error('Server did not start');
  }
  async function post(route, body, key = {}) {
    const response = await fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json', ...key }, body: JSON.stringify(body) });
    return { code: response.status, data: await response.json() };
  }
  assert.equal((await fetch(base + '/api/history')).status, 401);
  const history = await (await fetch(base + '/api/history', { headers: { 'x-api-key': 'test-api-key' } })).json();
  const login = await fetch(base + '/api/history/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: 'test-api-key' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(base + '/api/history', { headers: { cookie } })).status, 200);
  assert.equal((await fetch(base + '/api/history', { headers: { cookie: cookie.slice(0, -1) + (cookie.endsWith('0') ? '1' : '0') } })).status, 401);
  assert.equal(history.items[0].keyword, 'animation');
  assert.equal(history.items[0].companyCount, 1);
  assert.deepEqual(history.items[0].companies, ['Animation Jobs']);
  assert.equal(history.items[0].profiles[0].name, 'Jane Doe');
  assert.equal(history.items[0].profiles[0].headline, 'Founder and CEO');
  assert.equal((await fetch(base + '/api/status?id=search_seed')).status, 401);
  const stored = await (await fetch(base + '/api/status?id=search_seed', { headers: { 'x-api-key': 'test-api-key' } })).json();
  assert.equal(stored.companies[0].contact.scan.result.about, 'Studio founder');
  const first = await post('/api/search', { keyword: 'alpha' });
  const second = await post('/api/search', { keyword: 'beta' });
  const third = await post('/api/search', { keyword: 'gamma' });
  assert.deepEqual([first.code, second.code, third.code], [202, 202, 202]);
  assert.deepEqual([first.data.queuePosition, second.data.queuePosition, third.data.queuePosition], [1, 2, 3]);
  const worker = { 'x-worker-key': 'test-worker-key' };
  const claimedFirst = (await post('/worker/search-claim', {}, worker)).data.item;
  assert.equal(claimedFirst.id, first.data.id);
  assert.equal((await post('/worker/search-claim', {}, worker)).data.item, null);
  assert.equal((await fetch(base + '/api/status?id=' + second.data.id)).status, 401);
  const waiting = await (await fetch(base + '/api/status?id=' + second.data.id, { headers: { 'x-search-token': second.data.viewToken } })).json();
  assert.equal(waiting.phase, 'queued');
  assert.equal(waiting.queuePosition, 2);
  await post('/worker/search-result', { id: claimedFirst.id, claimToken: claimedFirst.claimToken, error: 'test completed' }, worker);
  const claimedSecond = (await post('/worker/search-claim', {}, worker)).data.item;
  assert.equal(claimedSecond.id, second.data.id);
  await post('/worker/search-result', { id: claimedSecond.id, claimToken: claimedSecond.claimToken, error: 'test completed' }, worker);
  assert.equal((await post('/worker/search-claim', {}, worker)).data.item.id, third.data.id);
});
