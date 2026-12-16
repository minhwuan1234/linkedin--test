// F.Scout Hub — webhook + hàng đợi chạy trên Railway.
// App ngoài gửi list profile vào đây; worker trên Mac lấy job về quét rồi gửi kết quả lên.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { findPrimaryContact } = require('./apollo');
const { createStore } = require('./storage');

const PORT = Number(process.env.PORT || 8080);
const API_KEY = process.env.API_KEY || '';        // cho app ngoài gửi job / đọc kết quả
const WORKER_KEY = process.env.WORKER_KEY || '';  // cho worker trên Mac
const APOLLO_API_KEY = process.env.APOLLO_API_KEY || '';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const store = createStore({ databaseUrl: process.env.DATABASE_URL || '', dataDir: DATA_DIR });

const log = (...a) => console.log(new Date().toISOString(), ...a);
let state = { jobs: [], companySearches: [], searchRequests: [], paused: false, pauseReason: '', worker: {} };
let changedVersion = 0, savedVersion = 0, flushPromise = null, storageError = '';
const save = () => { changedVersion++; };
async function flush() {
  if (flushPromise) return flushPromise;
  if (savedVersion === changedVersion) return;
  flushPromise = (async () => {
    while (savedVersion < changedVersion) {
      const version = changedVersion;
      await store.write(JSON.parse(JSON.stringify(state)));
      savedVersion = version; storageError = '';
    }
  })().catch(error => { storageError = error.message; log('Lỗi lưu database:', error.message); })
    .finally(() => { flushPromise = null; });
  return flushPromise;
}
setInterval(() => { void flush(); }, 1000);
async function loadState() {
  const stored = await store.load();
  if (stored) state = { ...state, ...stored };
  if (!Array.isArray(state.jobs)) state.jobs = [];
  if (!Array.isArray(state.companySearches)) state.companySearches = [];
  if (!Array.isArray(state.searchRequests)) state.searchRequests = [];
  let recovered = false;
  for (const search of state.searchRequests) {
    if (search.status === 'running') { search.status = 'queued'; search.claimToken = null; recovered = true; }
    if (search.contactBatch?.status === 'running') { search.contactBatch.status = 'error'; search.contactBatch.error = 'Lượt tra Apollo bị ngắt; hãy thử lại.'; recovered = true; }
    for (const company of search.companies || []) for (const item of [company, ...(company.suggestedCompanies || [])])
      if (item.contact?.status === 'pending') { item.contact = { status: 'error', error: 'Lượt tra Apollo bị ngắt; hãy thử lại.' }; recovered = true; }
  }
  for (const search of state.companySearches) for (const company of search.companies || []) for (const item of [company, ...(company.suggestedCompanies || [])])
    if (item.contact?.status === 'pending') { item.contact = { status: 'error', error: 'Lượt tra Apollo bị ngắt; hãy thử lại.' }; recovered = true; }
  for (const job of state.jobs) for (const item of job.items || []) if (item.status === 'running') { item.status = 'queued'; job.status = 'queued'; recovered = true; }
  if (Object.keys(state.worker || {}).length) { state.worker = {}; recovered = true; }
  if (recovered) { save(); await flush(); }
}

// item đang "running" quá 10 phút mà worker không trả kết quả → trả về hàng đợi
setInterval(() => {
  const now = Date.now();
  for (const j of state.jobs) for (const it of j.items)
    if (it.status === 'running' && now - (it.claimedAt || 0) > 10 * 60000) { it.status = 'queued'; save(); }
}, 30000);
setInterval(() => {
  for (const request of state.searchRequests) {
    if (request.status === 'running' && Date.now() - request.claimedAt > 10 * 60000) {
      request.status = 'queued'; request.claimToken = null; save();
    }
  }
}, 30000);

function normUrl(u) {
  const s = String(typeof u === 'object' && u ? u.url || u.linkedin || '' : u || '').trim();
  const m = s.match(/(?:linkedin\.com\/)?in\/([^/?#\s]+)/i);
  return m ? `https://www.linkedin.com/in/${decodeURIComponent(m[1]).replace(/\/$/, '')}/` : null;
}
function normCompanyUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['www.linkedin.com', 'linkedin.com'].includes(url.hostname.toLowerCase())) return null;
    const match = url.pathname.match(/^\/company\/([a-zA-Z0-9_-]+)\/?$/);
    return match ? `https://www.linkedin.com/company/${match[1]}/` : null;
  } catch { return null; }
}
function addCompanySearch(body) {
  const keyword = typeof body.keyword === 'string' ? body.keyword.trim() : '';
  if (!keyword || keyword.length > 200) throw new Error('Keyword phải dài từ 1 đến 200 ký tự');
  if (!Array.isArray(body.companies) || body.companies.length > 1000) throw new Error('companies phải là mảng tối đa 1000 mục');
  const companies = [], seen = new Set();
  for (const item of body.companies) {
    if (!item || typeof item !== 'object') throw new Error('Company không hợp lệ');
    const url = normCompanyUrl(item.url);
    if (!url) throw new Error('URL company không hợp lệ');
    if (seen.has(url)) continue;
    seen.add(url);
    const suggestedCompanies = [], suggestedSeen = new Set();
    for (const suggestion of Array.isArray(item.suggestedCompanies) ? item.suggestedCompanies.slice(0, 100) : []) {
      const suggestedUrl = normCompanyUrl(suggestion?.url);
      if (!suggestedUrl || suggestedUrl === url || suggestedSeen.has(suggestedUrl)) continue;
      suggestedSeen.add(suggestedUrl);
      suggestedCompanies.push({ url: suggestedUrl, name: typeof suggestion.name === 'string' ? suggestion.name.trim().slice(0, 300) : '' });
    }
    companies.push({ url, name: typeof item.name === 'string' ? item.name.trim().slice(0, 300) : '', suggestedCompanies });
  }
  const search = { id: 'companies_' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'), keyword, createdAt: Date.now(), companies };
  state.companySearches.unshift(search); save();
  return search;
}
function contactTargets(request, url) {
  const saved = state.companySearches.find(x => x.id === request.searchId);
  return [...request.companies, ...(saved?.companies || [])]
    .flatMap(company => [company, ...(company.suggestedCompanies || [])])
    .filter(company => company.url === url);
}
function setCompanyContact(request, url, contact) {
  for (const target of contactTargets(request, url)) target.contact = contact;
  save();
}
function companyUrls(request) {
  return [...new Set(request.companies.flatMap(company =>
    [company.url, ...(company.suggestedCompanies || []).map(suggestion => suggestion.url)]))];
}
function apolloErrorMessage(error) {
  const message = String(error?.message || '');
  if (/HTTP (401|403)/.test(message)) return 'Apollo từ chối API key hoặc quyền truy cập. Hãy kiểm tra cấu hình Railway.';
  if (/HTTP 429/.test(message)) return 'Apollo đang giới hạn số lượt tra cứu. Hãy thử lại sau.';
  if (/timeout|timed out|abort/i.test(message)) return 'Apollo phản hồi quá lâu. Hãy thử lại sau.';
  return 'Không tra được người liên hệ qua Apollo. Hãy thử lại sau.';
}
async function runContactBatch(request, urls, apolloKey) {
  for (const url of urls) {
    const target = contactTargets(request, url)[0];
    if (!target || ['found', 'none'].includes(target.contact?.status)) {
      request.contactBatch.completed++; save(); continue;
    }
    setCompanyContact(request, url, { status: 'pending' });
    try {
      const contact = await findPrimaryContact(target, apolloKey);
      setCompanyContact(request, url, contact ? { status: 'found', ...contact } : { status: 'none' });
    } catch (error) {
      log('Lỗi Apollo:', error.message);
      setCompanyContact(request, url, { status: 'error', error: apolloErrorMessage(error) });
      if (/HTTP (401|403)/.test(error.message)) {
        request.contactBatch = { ...request.contactBatch, status: 'error', error: 'Apollo từ chối API key hoặc quyền truy cập endpoint' };
        save();
        break;
      }
    }
    request.contactBatch.completed++; save();
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (request.contactBatch.status === 'running') request.contactBatch.status = 'done';
  const profiles = [...new Set(urls.map(url => contactTargets(request, url)[0]?.contact?.url).filter(Boolean))];
  if (profiles.length) {
    const job = addJob({ profiles, label: `Contact · ${request.keyword}`, source: 'apollo' });
    request.scanJobId = job.id;
  }
  save();
}
function addJob({ profiles = [], callbackUrl = '', label = '', callbackEach = false, email = [], source = 'webhook' }) {
  const seen = new Set(), items = [];
  for (const p of profiles) {
    const url = normUrl(p);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    items.push({ url, meta: typeof p === 'object' ? p : null, status: 'queued', result: null, error: '' });
  }
  if (!items.length) throw new Error('Không có URL profile hợp lệ (cần dạng linkedin.com/in/...)');
  const job = { id: 'job_' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'), label, source, callbackUrl, callbackEach, email, delivery: [], createdAt: Date.now(), status: 'queued', items };
  state.jobs.unshift(job); save();
  log(`+ ${job.id} (${source}) ${items.length} profile`);
  return job;
}
function scanState(request) {
  const job = state.jobs.find(item => item.id === request.scanJobId);
  if (!job) return null;
  const byUrl = new Map(job.items.map(item => [item.url, item]));
  const decorate = company => ({ ...company,
    contact: company.contact?.url ? { ...company.contact, scan: (() => {
      const item = byUrl.get(normUrl(company.contact.url));
      return item ? { status: item.status, result: item.result, error: item.error } : null;
    })() } : company.contact,
    suggestedCompanies: (company.suggestedCompanies || []).map(decorate) });
  return { job, companies: request.companies.map(decorate) };
}
function searchView(request) {
  const workerOnline = Date.now() - (state.worker?.heartbeat || 0) < 15000;
  const pendingSearches = state.searchRequests.slice().reverse().filter(item => ['queued', 'running'].includes(item.status));
  const queuePosition = request.status === 'queued' ? pendingSearches.findIndex(item => item.id === request.id) + 1 : null;
  const scan = scanState(request);
  const scanDone = scan?.job.items.filter(item => ['done', 'error'].includes(item.status)).length || 0;
  const scanSuccess = scan?.job.items.filter(item => item.status === 'done').length || 0;
  const companyTotal = request.contactBatch?.total || 0;
  const contactsFound = new Set(request.companies.flatMap(company =>
    [company, ...(company.suggestedCompanies || [])]).filter(item => item.contact?.status === 'found').map(item => item.url)).size;
  const stage = request.status === 'queued' ? 'queued'
    : request.status === 'running' ? 'searching_companies'
    : request.status === 'error' ? 'failed'
    : request.contactBatch?.status === 'running' ? 'finding_contacts'
    : scan && scan.job.status !== 'done' ? 'scanning_profiles'
    : request.contactBatch?.status === 'error' ? 'failed'
    : scan?.job.items.some(item => item.status === 'error') ? 'completed_with_errors'
    : 'completed';
  const active = ['queued', 'searching_companies', 'finding_contacts', 'scanning_profiles'].includes(stage);
  const progress = { companiesFound: request.companies.length, companiesToCheck: companyTotal,
    contactsChecked: request.contactBatch?.completed || 0, contactsFound,
    profilesTotal: scan?.job.items.length || 0, profilesCompleted: scanDone,
    profilesSucceeded: scanSuccess, profilesFailed: scanDone - scanSuccess };
  const status = request.status === 'queued'
    ? queuePosition > 1 ? `Đang chờ trong hàng đợi · vị trí ${queuePosition}`
      : workerOnline ? 'Đang chờ worker Mac nhận job…' : 'Worker Mac chưa kết nối. Hãy chạy npm run worker trên Mac.'
    : request.status === 'running' ? 'Đang tìm trên LinkedIn…'
    : request.status === 'error' ? request.error
    : request.contactBatch?.status === 'running' ? `Đang tìm người liên hệ qua Apollo… ${request.contactBatch.completed}/${request.contactBatch.total}`
    : request.contactBatch?.status === 'error' ? `Tìm thấy ${request.companies.length} công ty · ${request.contactBatch.error}`
    : scan && scan.job.status !== 'done' ? `Đã tra ${companyTotal} công ty · đang quét ${scanDone}/${scan.job.items.length} profile liên hệ trên Mac…`
    : scan ? `Đã tra ${companyTotal} công ty · quét ${scanSuccess}/${scan.job.items.length} profile liên hệ thành công`
    : `Đã tra ${companyTotal} công ty · không tìm thấy profile liên hệ để quét`;
  return { id: request.id, keyword: request.keyword, createdAt: request.createdAt,
    phase: request.status, stage, progress, queuePosition, active,
    workerOnline, contactBatch: request.contactBatch || null,
    scanBatch: scan ? { jobId: scan.job.id, status: scan.job.status, total: scan.job.items.length, completed: scanDone } : null,
    status, companies: scan?.companies || request.companies };
}
function historyEntry(request) {
  const companies = new Map();
  for (const company of request.companies || [])
    for (const item of [company, ...(company.suggestedCompanies || [])])
      if (!companies.has(item.url)) companies.set(item.url, item);
  const job = state.jobs.find(item => item.id === request.scanJobId);
  const scanned = job?.items.filter(item => item.status === 'done') || [];
  const active = searchView(request).active;
  return {
    id: request.id, keyword: request.keyword, createdAt: request.createdAt,
    status: active ? 'active' : request.status === 'error' ? 'error' : 'done',
    companyCount: companies.size, scannedCount: scanned.length,
    companies: [...companies.values()].slice(0, 5).map(company => company.name || company.url),
    profiles: scanned.slice(0, 3).map(item => ({
      name: item.result?.name || item.url,
      headline: item.result?.headline || '',
      url: item.url
    }))
  };
}
function queueSearch(body) {
  const keyword = typeof body.keyword === 'string' ? body.keyword.trim() : '';
  if (!keyword || keyword.length > 200) return { error: 'Keyword phải dài từ 1 đến 200 ký tự', code: 400 };
  const request = { id: 'search_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), keyword, status: 'queued', createdAt: Date.now(), companies: [], error: '' };
  state.searchRequests.unshift(request); save();
  return { request };
}
function searchInProgress(request) {
  if (request.status === 'running' || request.contactBatch?.status === 'running') return true;
  const scanJob = state.jobs.find(job => job.id === request.scanJobId);
  return !!scanJob && scanJob.status !== 'done';
}
function scanProgress(job) {
  const completed = job.items.filter(item => ['done', 'error'].includes(item.status)).length;
  return { total: job.items.length, completed, succeeded: job.items.filter(item => item.status === 'done').length,
    failed: job.items.filter(item => item.status === 'error').length, queued: job.items.filter(item => item.status === 'queued').length };
}
function hubStatus() {
  const workerOnline = Date.now() - (state.worker?.heartbeat || 0) < 15000;
  const activeSearch = state.searchRequests.find(searchInProgress);
  const queuedSearches = state.searchRequests.filter(request => request.status === 'queued').length;
  const activeScans = state.jobs.filter(job => job.status !== 'done');
  const queuedProfiles = activeScans.reduce((count, job) => count + job.items.filter(item => item.status === 'queued').length, 0);
  const workPending = !!activeSearch || queuedSearches > 0 || activeScans.length > 0;
  return { service: 'fscout-hub', state: storageError ? 'degraded' : state.paused ? 'paused' : !workerOnline && workPending ? 'waiting_for_worker' : workPending ? 'busy' : 'idle',
    storageHealthy: !storageError, workerOnline, paused: state.paused,
    queue: { searches: queuedSearches, scanJobs: activeScans.length, profiles: queuedProfiles },
    currentSearch: activeSearch ? { id: activeSearch.id, keyword: activeSearch.keyword, stage: searchView(activeSearch).stage } : null,
    checkedAt: Date.now() };
}
const csvCell = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
const COLS = ['url', 'status', 'name', 'headline', 'connections', 'about', 'experience', 'error', 'meta'];
const csvRow = i => { const r = i.result || {}; return [i.url, i.status, r.name, r.headline, r.connections, r.about,
  (r.experience || []).map(e => `${e.title} | ${e.company} | ${e.dates}${e.duration ? ' (' + e.duration + ')' : ''}`).join('\n'), i.error, i.meta ? JSON.stringify(i.meta) : ''].map(csvCell).join(','); };
function toCsv(job) { return '﻿' + [COLS.join(','), ...job.items.map(csvRow)].join('\r\n'); }
const streams = new Map(); // jobId -> [fn(idx)]
const BASE = (process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : '')).replace(/\/+$/, '');
const csvUrl = j => `${BASE}/jobs/${j.id}/csv`;
const flat = (j, i) => ({ url: i.url, status: i.status, error: i.error, meta: i.meta, ...(i.result || {}) });
const waiters = new Map(); // jobId -> [fn]
const note = (job, what, ok, detail = '') => { (job.delivery = job.delivery || []).push({ at: Date.now(), what, ok, detail: String(detail).slice(0, 200) }); save(); };
async function postJSON(url, body, job, what = 'callback') {
  for (let n = 1; n <= 4; n++) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
      log(what, r.status, url, 'lần', n);
      if (r.ok) { if (job) note(job, what, true, `${r.status} ${url}`); return true; }
    } catch (e) { log(what + ' lỗi', url, e.message, 'lần', n); }
    await new Promise(r => setTimeout(r, n * 15000));
  }
  if (job) note(job, what, false, url);
  return false;
}
async function sendEmail(job) {
  const to = [].concat(job.email || []).filter(Boolean);
  if (!to.length) return;
  const key = process.env.RESEND_API_KEY, from = process.env.MAIL_FROM;
  if (!key || !from) { note(job, 'email', false, 'Hub chưa đặt RESEND_API_KEY / MAIL_FROM'); return; }
  const done = job.items.filter(i => i.status === 'done').length;
  const name = (job.label || job.id).replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || job.id;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({ from, to, subject: `F.Scout xong: ${job.label || job.id} (${done}/${job.items.length} profile)`,
        html: `<p>Đã quét xong <b>${done}/${job.items.length}</b> profile.</p><p>File CSV đính kèm. Tải lại: <a href="${csvUrl(job)}?key=">${csvUrl(job)}</a> (cần x-api-key)</p>`,
        attachments: [{ filename: name + '.csv', content: Buffer.from(toCsv(job)).toString('base64') }] }), signal: AbortSignal.timeout(30000) });
    const t = await r.text(); log('email', r.status, to.join(','));
    note(job, 'email', r.ok, r.ok ? to.join(',') : t);
  } catch (e) { note(job, 'email', false, e.message); }
}
function finishIfDone(job) {
  if (job.items.some(i => i.status === 'queued' || i.status === 'running')) { job.status = 'running'; return; }
  if (job.status === 'done') return;
  job.status = 'done'; job.finishedAt = Date.now();
  (waiters.get(job.id) || []).forEach(f => f()); waiters.delete(job.id);
  if (job.callbackUrl) postJSON(job.callbackUrl, { event: 'job.done', jobId: job.id, label: job.label, csvUrl: csvUrl(job), csv: toCsv(job), results: job.items.map(i => flat(job, i)) }, job);
  sendEmail(job);
}

const send = (res, code, obj) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,x-api-key,x-worker-key', 'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS' });
  res.end(code === 204 ? '' : JSON.stringify(obj));
};
const readBody = req => new Promise((ok, bad) => {
  let b = ''; req.on('data', c => { b += c; if (b.length > 5e6) req.destroy(); });
  req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch { bad(new Error('JSON không hợp lệ')); } });
});
const eq = (a, b) => !!a && !!b && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const ui = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
const openApi = JSON.parse(fs.readFileSync(path.join(__dirname, 'openapi.json'), 'utf8'));
const sendHtml = (res, html) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(html); };

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') return send(res, 204);
    const u = new URL(req.url, 'http://x');
    const p = u.pathname.replace(/\/+$/, '') || '/';
    const w = state.worker || {};
    if (req.method === 'GET' && p === '/') return sendHtml(res, ui);
    if (req.method === 'GET' && p === '/openapi.json') return send(res, 200, openApi);
    if (p === '/health') return send(res, 200, { ok: !storageError, service: 'fscout-hub', storage: store.kind, storageHealthy: !storageError, paused: state.paused, pauseReason: state.pauseReason, workerOnline: Date.now() - (w.heartbeat || 0) < 60000, queued: state.jobs.reduce((n, j) => n + j.items.filter(i => i.status === 'queued').length, 0) });
    if (req.method === 'POST' && p === '/api/search') {
      const queued = queueSearch(await readBody(req));
      return queued.error ? send(res, queued.code, { error: queued.error }) : send(res, 202, { id: queued.request.id, queuePosition: searchView(queued.request).queuePosition });
    }
    if (req.method === 'GET' && p === '/api/status') {
      const request = state.searchRequests.find(x => x.id === u.searchParams.get('id'));
      if (!request) return send(res, 404, { error: 'Không thấy lượt tìm kiếm' });
      return send(res, 200, searchView(request));
    }
    if (req.method === 'GET' && p === '/api/history') {
      const offset = Math.max(0, Number.parseInt(u.searchParams.get('offset') || '0', 10) || 0);
      const limit = Math.min(50, Math.max(1, Number.parseInt(u.searchParams.get('limit') || '20', 10) || 20));
      const items = state.searchRequests.slice(offset, offset + limit).map(historyEntry);
      return send(res, 200, { items, total: state.searchRequests.length, nextOffset: offset + items.length < state.searchRequests.length ? offset + items.length : null });
    }
    // ---- worker (Mac) ----
    if (p.startsWith('/worker/')) {
      if (!eq(req.headers['x-worker-key'], WORKER_KEY)) return send(res, 401, { error: 'Sai x-worker-key' });
      const b = req.method === 'POST' ? await readBody(req) : {};
      state.worker = { ...w, heartbeat: Date.now(), info: b.info || w.info };
      if (p === '/worker/heartbeat') { save(); return send(res, 200, { ok: true, paused: state.paused }); }
      if (p === '/worker/search-claim') {
        state.worker.heartbeat = Date.now();
        if (state.searchRequests.some(searchInProgress)) return send(res, 200, { item: null });
        const request = state.searchRequests.slice().reverse().find(x => x.status === 'queued');
        if (!request) return send(res, 200, { item: null });
        request.status = 'running'; request.claimedAt = Date.now(); request.claimToken = crypto.randomBytes(16).toString('hex'); save();
        return send(res, 200, { item: { id: request.id, keyword: request.keyword, claimToken: request.claimToken } });
      }
      if (p === '/worker/search-result') {
        const request = state.searchRequests.find(x => x.id === b.id);
        if (!request || request.status !== 'running' || !eq(b.claimToken, request.claimToken)) return send(res, 409, { error: 'Yêu cầu đã hết hạn hoặc không hợp lệ' });
        if (b.error) { request.status = 'error'; request.error = String(b.error).slice(0, 500); }
        else {
          const saved = addCompanySearch({ keyword: request.keyword, companies: b.companies });
          request.status = 'done'; request.companies = saved.companies; request.searchId = saved.id;
          const urls = companyUrls(request);
          if (!APOLLO_API_KEY) request.contactBatch = { status: 'error', total: urls.length, completed: 0, error: 'Chưa đặt APOLLO_API_KEY trên Railway' };
          else if (urls.length > 100) request.contactBatch = { status: 'error', total: urls.length, completed: 0, error: 'Quá 100 công ty trong một lượt Apollo' };
          else {
            request.contactBatch = { status: 'running', total: urls.length, completed: 0 };
            void runContactBatch(request, urls, APOLLO_API_KEY).catch(error => {
              log('Lỗi Apollo:', error.message);
              request.contactBatch = { ...request.contactBatch, status: 'error', error: apolloErrorMessage(error) }; save();
            });
          }
        }
        request.claimToken = null; request.finishedAt = Date.now(); save();
        return send(res, 200, { ok: true });
      }
      if (p === '/worker/claim') {
        if (state.paused) { save(); return send(res, 200, { item: null, paused: true }); }
        const job = state.jobs.slice().reverse().find(j => j.items.some(i => i.status === 'queued'));
        if (!job) { save(); return send(res, 200, { item: null }); }
        const idx = job.items.findIndex(i => i.status === 'queued');
        job.items[idx].status = 'running'; job.items[idx].claimedAt = Date.now(); job.status = 'running'; save();
        return send(res, 200, { item: { jobId: job.id, idx, url: job.items[idx].url } });
      }
      if (p === '/worker/result') {
        const job = state.jobs.find(j => j.id === b.jobId);
        const it = job?.items[b.idx];
        if (!it) return send(res, 404, { error: 'Không thấy item' });
        if (b.auth) { it.status = 'queued'; save(); return send(res, 200, { ok: true }); }
        it.status = b.status === 'done' ? 'done' : 'error';
        it.result = b.result || null; it.error = b.error || '';
        if (it.status === 'done' && job.callbackUrl && job.callbackEach) postJSON(job.callbackUrl, { event: 'profile.done', jobId: job.id, label: job.label, profile: it.result, meta: it.meta }, null, 'profile.done');
        (streams.get(job.id) || []).slice().forEach(f => f(b.idx));
        finishIfDone(job); save();
        return send(res, 200, { ok: true });
      }
      if (p === '/worker/state') return send(res, 200, state); // worker mirror về Mac cho app F.Scout
      if (p === '/worker/command') { // lệnh từ app F.Scout qua worker
        if (b.type === 'scan') { const j = addJob({ ...b, source: 'app' }); return send(res, 200, { jobId: j.id }); }
        if (b.type === 'pause') { state.paused = true; state.pauseReason = b.reason || 'Tạm dừng thủ công'; }
        if (b.type === 'resume') { state.paused = false; state.pauseReason = ''; }
        if (b.type === 'retry') for (const j of state.jobs) for (const i of j.items)
          if (i.status === 'error' && (!b.jobId || j.id === b.jobId) && (!Array.isArray(b.urls) || b.urls.includes(i.url))) { i.status = 'queued'; i.error = ''; j.status = 'queued'; }
        if (b.type === 'requeue') for (const j of state.jobs) for (const i of j.items) if (b.urls?.includes(i.url) && i.status === 'done') { i.status = 'queued'; i.result = null; j.status = 'queued'; }
        if (b.type === 'clear') state.jobs = state.jobs.filter(j => j.status !== 'done');
        if (b.type === 'cancel') state.jobs = state.jobs.filter(j => j.id !== b.jobId);
        save(); return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'Not found' });
    }

    // ---- app ngoài ----
    const key = req.headers['x-api-key'] || u.searchParams.get('key');
    if (!eq(key, API_KEY)) return send(res, 401, { error: 'Sai hoặc thiếu x-api-key' });
    if (p.startsWith('/v1/') && !eq(req.headers['x-api-key'], API_KEY)) return send(res, 401, { error: 'Cần header x-api-key' });
    if (req.method === 'GET' && p === '/v1/status') return send(res, 200, hubStatus());
    if (req.method === 'POST' && p === '/v1/searches') {
      const queued = queueSearch(await readBody(req));
      return queued.error ? send(res, queued.code, { error: queued.error }) : send(res, 202, { id: queued.request.id, queuePosition: searchView(queued.request).queuePosition, statusUrl: `${BASE}/v1/searches/${queued.request.id}` });
    }
    if (req.method === 'GET' && p === '/v1/searches')
      return send(res, 200, state.searchRequests.map(request => { const view = searchView(request); return { id: request.id, keyword: request.keyword, createdAt: request.createdAt, stage: view.stage, progress: view.progress, active: view.active, queuePosition: view.queuePosition, scanJobId: request.scanJobId || null }; }));
    const searchMatch = p.match(/^\/v1\/searches\/(search_[a-z0-9]+)$/);
    if (req.method === 'GET' && searchMatch) {
      const request = state.searchRequests.find(item => item.id === searchMatch[1]);
      return request ? send(res, 200, searchView(request)) : send(res, 404, { error: 'Không thấy lượt tìm kiếm' });
    }
    if (req.method === 'POST' && p === '/v1/scans') {
      const body = await readBody(req);
      const profiles = Array.isArray(body) ? body : body.profiles || body.urls || [];
      const job = addJob({ profiles, label: body.label || '', callbackUrl: body.callbackUrl || '', callbackEach: !!body.callbackEach, source: 'api' });
      return send(res, 202, { jobId: job.id, queued: job.items.length, statusUrl: `${BASE}/v1/scans/${job.id}`, csvUrl: `${BASE}/v1/scans/${job.id}/csv` });
    }
    const scanMatch = p.match(/^\/v1\/scans\/(job_[a-z0-9]+)$/);
    if (req.method === 'GET' && scanMatch) {
      const job = state.jobs.find(item => item.id === scanMatch[1]);
      return job ? send(res, 200, { id: job.id, label: job.label, status: job.status, active: job.status !== 'done', progress: scanProgress(job), createdAt: job.createdAt, results: job.items.map(item => flat(job, item)) }) : send(res, 404, { error: 'Không thấy job' });
    }
    const scanCsvMatch = p.match(/^\/v1\/scans\/(job_[a-z0-9]+)\/csv$/);
    if (req.method === 'GET' && scanCsvMatch) {
      const job = state.jobs.find(item => item.id === scanCsvMatch[1]);
      if (!job) return send(res, 404, { error: 'Không thấy job' });
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${job.id}.csv"`, 'x-job-status': job.status });
      return res.end(toCsv(job));
    }
    if (req.method === 'POST' && p === '/company-searches') {
      const search = addCompanySearch(await readBody(req));
      return send(res, 201, search);
    }
    if (req.method === 'GET' && p === '/company-searches')
      return send(res, 200, state.companySearches.map(({ id, keyword, createdAt, companies }) => ({ id, keyword, createdAt, count: companies.length })));
    const companyMatch = p.match(/^\/company-searches\/(companies_[a-z0-9]+)$/);
    if (req.method === 'GET' && companyMatch) {
      const search = state.companySearches.find(x => x.id === companyMatch[1]);
      return search ? send(res, 200, search) : send(res, 404, { error: 'Không thấy lượt tìm kiếm' });
    }
    if (req.method === 'POST' && p === '/scan') {
      const b = await readBody(req);
      const profiles = Array.isArray(b) ? b : b.profiles || b.urls || [];
      const job = addJob({ profiles, callbackUrl: b.callbackUrl || '', label: b.label || '', callbackEach: !!b.callbackEach, email: [].concat(b.email || b.emails || []).filter(Boolean) });
      const info = { jobId: job.id, queued: job.items.length, statusUrl: `${BASE}/jobs/${job.id}`, csvUrl: csvUrl(job) };
      if (b.wait === false || u.searchParams.get('wait') === '0') return send(res, 202, info);
      // chế độ chờ: trả CSV theo thời gian thực, xong profile nào ghi dòng đó
      const name = (job.label || job.id).replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || job.id;
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}.csv"`, 'x-job-id': job.id, 'cache-control': 'no-cache', 'x-accel-buffering': 'no', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-job-id' });
      res.write('﻿' + COLS.join(',') + '\r\n');
      const sent = new Set();
      const flush = () => job.items.forEach((it, k) => { if ((it.status === 'done' || it.status === 'error') && !sent.has(k)) { sent.add(k); res.write(csvRow(it) + '\r\n'); log('stream gửi dòng', `${sent.size}/${job.items.length}`, job.id); } });
      const fin = () => { flush(); if (job.status === 'done' || sent.size === job.items.length) { off(); clearInterval(ka); res.end(); log('stream xong', job.id); } };
      const list = streams.get(job.id) || streams.set(job.id, []).get(job.id);
      const fn = () => setImmediate(fin);
      const off = () => { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); };
      const ka = setInterval(() => { try { res.write('\r\n'); } catch {} }, +process.env.KA_MS || 15000);
      list.push(fn); res.on('close', () => { off(); clearInterval(ka); if (job.status !== 'done') log('stream đứt giữa chừng', job.id); });
      fin();
      return;
    }
    if (req.method === 'GET' && p === '/jobs') return send(res, 200, state.jobs.map(j => ({ id: j.id, label: j.label, status: j.status, total: j.items.length, done: j.items.filter(i => i.status === 'done').length, createdAt: j.createdAt })));
    const mc = p.match(/^\/jobs\/([\w]+)\/csv$/) || p.match(/^\/jobs\/([\w]+)\.csv$/);
    if (mc && req.method === 'GET') {
      const j = state.jobs.find(x => x.id === mc[1]);
      if (!j) return send(res, 404, { error: 'Không thấy job' });
      const name = (j.label || j.id).replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || j.id;
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}.csv"`, 'x-job-status': j.status, 'access-control-allow-origin': '*' });
      return res.end(toCsv(j));
    }
    const m = p.match(/^\/jobs\/([\w]+)$/);
    if (m && req.method === 'GET') { const j = state.jobs.find(x => x.id === m[1]); return j ? send(res, 200, { id: j.id, label: j.label, status: j.status, createdAt: j.createdAt, csvUrl: csvUrl(j), delivery: j.delivery || [], results: j.items.map(i => flat(j, i)) }) : send(res, 404, { error: 'Không thấy job' }); }
    if (m && req.method === 'DELETE') { state.jobs = state.jobs.filter(x => x.id !== m[1]); save(); return send(res, 200, { ok: true }); }
    send(res, 404, { error: 'Not found' });
  } catch (e) { send(res, 400, { error: e.message }); }
});
loadState().then(() => {
  server.listen(PORT, () => log(`fscout-hub on :${PORT}`, `storage=${store.kind}`, API_KEY ? '' : '(CẢNH BÁO: chưa đặt API_KEY)', WORKER_KEY ? '' : '(CẢNH BÁO: chưa đặt WORKER_KEY)'));
}).catch(async error => { log('Không mở được database:', error.message); await store.close().catch(() => {}); process.exit(1); });
process.once('SIGTERM', async () => {
  server.close();
  await flush();
  await store.close();
  process.exit(storageError ? 1 : 0);
});
