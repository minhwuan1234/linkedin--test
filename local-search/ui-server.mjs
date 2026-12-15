import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { searchCompanies, saveToHub } from './search.mjs';

const port = Number(process.env.FSCOUT_LOCAL_PORT || 4173);
let active = false;
let result = { status: '', companies: [] };

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

function send(res, code, value, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(value) : value);
}

async function run(keyword) {
  active = true;
  result = { status: 'Đang mở LinkedIn…', companies: [] };
  try {
    const companies = await searchCompanies(keyword, current => {
      result = { status: `Đang tìm… ${current.length} công ty`, companies: current };
    });
    result = { status: `Tìm thấy ${companies.length} công ty`, companies };
    try {
      const saved = await saveToHub(keyword, companies);
      if (saved) result.status += ' · Đã lưu vào Hub';
    } catch (error) {
      result.status += ` · Chưa lưu vào Hub: ${error.message}`;
    }
  } catch (error) {
    result = { status: error.message, companies: result.companies };
  } finally {
    active = false;
  }
}

createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (req.method === 'GET' && path === '/') return send(res, 200, html, 'text/html; charset=utf-8');
  if (req.method === 'GET' && path === '/api/status') return send(res, 200, { active, ...result });
  if (req.method === 'POST' && path === '/api/search') {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4096) return send(res, 413, { error: 'Keyword quá dài.' });
    }
    let keyword;
    try { keyword = JSON.parse(body).keyword?.trim(); } catch { return send(res, 400, { error: 'Keyword không hợp lệ.' }); }
    if (typeof keyword !== 'string' || !keyword || keyword.length > 200) return send(res, 400, { error: 'Keyword phải dài từ 1 đến 200 ký tự.' });
    if (active) return send(res, 409, { error: 'Đang có lượt tìm kiếm chạy.' });
    void run(keyword);
    return send(res, 202, { status: 'Đang tìm…' });
  }
  return send(res, 404, { error: 'Not found' });
}).listen(port, '127.0.0.1', () => console.log(`F.Scout local UI: http://127.0.0.1:${port}`));
