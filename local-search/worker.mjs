import { searchCompanies } from './search.mjs';
import { scanProfile } from './profile-scan.mjs';
import { scanWithRetry, userFacingError } from './retry-scan.mjs';

const hub = process.env.FSCOUT_HUB_URL?.replace(/\/+$/, '');
const key = process.env.FSCOUT_WORKER_KEY;
if (!hub || !key) throw new Error('Cần FSCOUT_HUB_URL và FSCOUT_WORKER_KEY');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function post(path, body = {}) {
  const response = await fetch(hub + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-worker-key': key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}: ${data.error || 'Lỗi Hub'}`);
  return data;
}

await post('/worker/heartbeat', { info: 'company-search' });
console.log(`Đã kết nối F.Scout Hub: ${hub}`);

let lastProfileScanFinishedAt = 0;
while (true) {
  try {
    const { item } = await post('/worker/search-claim');
    if (!item) {
      const { item: profile } = await post('/worker/claim');
      if (!profile) { await pause(3000); continue; }
      console.log('Quét profile:', profile.url);
      const heartbeat = setInterval(() => {
        post('/worker/heartbeat', { info: 'profile-scan' }).catch(error => console.error('Heartbeat:', error.message));
      }, 10000);
      let result;
      try {
        const remaining = 5000 - (Date.now() - lastProfileScanFinishedAt);
        if (lastProfileScanFinishedAt && remaining > 0) await pause(remaining);
        result = { status: 'done', result: await scanWithRetry(profile.url, scanProfile, {
        onRetry: attempt => console.warn(`Kết nối LinkedIn bị ngắt, thử lại profile lần ${attempt + 1}/3: ${profile.url}`)
        }) };
      }
      catch (error) { console.error('Lỗi quét profile:', error); result = { status: 'error', error: userFacingError(error) }; }
      finally { clearInterval(heartbeat); }
      await post('/worker/result', { jobId: profile.jobId, idx: profile.idx, ...result });
      lastProfileScanFinishedAt = Date.now();
      console.log(result.error || `Đã quét ${profile.url}`);
      continue;
    }
    console.log('Tìm:', item.keyword);
    const heartbeat = setInterval(() => {
      post('/worker/heartbeat', { info: 'company-search' }).catch(error => console.error('Heartbeat:', error.message));
    }, 10000);
    let result;
    try { result = { companies: await searchCompanies(item.keyword, companies => console.log('Đã mở', companies.length, 'company')) }; }
    catch (error) { console.error('Lỗi tìm công ty:', error); result = { error: userFacingError(error, 'search') }; }
    finally { clearInterval(heartbeat); }
    await post('/worker/search-result', { id: item.id, claimToken: item.claimToken, ...result });
    console.log(result.error || `Đã gửi ${result.companies.length} company`);
  } catch (error) {
    console.error(error.message);
    await pause(5000);
  }
}
