import { createServer } from 'node:http';
import { searchCompanies, saveToHub } from './search.mjs';

const port = Number(process.env.FSCOUT_LOCAL_PORT || 4173);
let active = false;
let result = { status: '', companies: [] };

const html = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>F.Scout</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f7f7;color:#171717;font-family:system-ui,-apple-system,sans-serif}main{width:min(620px,calc(100vw - 40px))}form{width:100%}input{width:100%;height:64px;padding:0 22px;border:1px solid #dedede;border-radius:16px;background:#fff;box-shadow:0 8px 30px #0000000a;outline:0;font:17px system-ui,-apple-system,sans-serif}input:focus{border-color:#777}#status:empty,#results:empty{display:none}#status{margin:14px 4px 6px;color:#666;font-size:14px}#results{max-height:45vh;overflow:auto;border-radius:12px;background:#fff}.item{padding:11px 14px;border-bottom:1px solid #eee}.item:last-child{border-bottom:0}.item a{color:#222;text-decoration:none}.item a:hover{text-decoration:underline}.item small{display:block;margin-top:3px;color:#888;overflow-wrap:anywhere}.suggestions{margin:8px 0 0 14px;padding:0 0 0 12px;border-left:2px solid #eee}.suggestions a{display:block;padding:3px 0;color:#666;font-size:13px;overflow-wrap:anywhere}
</style></head><body><main><form id="form"><input id="keyword" aria-label="Keyword" autocomplete="off" required></form><div id="status" role="status" aria-live="polite"></div><div id="results"></div></main><script>
const form=document.querySelector('#form'),input=document.querySelector('#keyword'),status=document.querySelector('#status'),results=document.querySelector('#results');let timer;
form.addEventListener('submit',async e=>{e.preventDefault();const keyword=input.value.trim();if(!keyword)return;input.disabled=true;status.textContent='Đang tìm…';results.replaceChildren();try{const r=await fetch('/api/search',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({keyword})});const data=await r.json();if(!r.ok)throw Error(data.error||'Không tìm được kết quả');clearInterval(timer);timer=setInterval(poll,1200);await poll()}catch(e){status.textContent=e.message;input.disabled=false}});
async function poll(){try{const r=await fetch('/api/status');const data=await r.json();status.textContent=data.status||'';results.replaceChildren(...data.companies.map(c=>{const row=document.createElement('div');row.className='item';const a=document.createElement('a');a.href=c.url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=c.name||c.url;const small=document.createElement('small');small.textContent=c.url;row.append(a,small);if(c.suggestedCompanies?.length){const suggestions=document.createElement('div');suggestions.className='suggestions';for(const suggested of c.suggestedCompanies){const link=document.createElement('a');link.href=suggested.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent=suggested.name||suggested.url;suggestions.append(link)}row.append(suggestions)}return row}));if(!data.active){clearInterval(timer);input.disabled=false}}catch{status.textContent='Mất kết nối';clearInterval(timer);input.disabled=false}}
</script></body></html>`;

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
