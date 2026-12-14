import { chromium } from 'playwright';
import { resolve } from 'node:path';
import { companyUrl, searchUrl } from './search-lib.mjs';

const profileDir = resolve(process.env.FSCOUT_BROWSER_PROFILE || '.browser-profile');

export async function login() {
  const context = await chromium.launchPersistentContext(profileDir, { headless: false });
  try {
    const page = context.pages()[0] || await context.newPage();
    await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded' });
    console.log('Đăng nhập LinkedIn trong Chromium. Đóng cửa sổ Chromium khi hoàn tất.');
    await new Promise(resolve => context.once('close', resolve));
  } finally {
    await context.close().catch(() => {});
  }
}

export async function searchCompanies(keyword, onProgress = () => {}) {
  const context = await chromium.launchPersistentContext(profileDir, { headless: false });
  try {
    const page = context.pages()[0] || await context.newPage();
    await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded' });
    if (!new URL(page.url()).pathname.startsWith('/feed'))
      throw new Error('Phiên LinkedIn chưa đăng nhập. Chạy npm run login trên Mac.');

    const found = new Map();
    for (let number = 1; number <= 5 && found.size < 50; number++) {
      await page.goto(searchUrl(keyword, number), { waitUntil: 'domcontentloaded' });
      if (!page.url().includes('/search/results/companies/'))
        throw new Error('LinkedIn không mở được trang kết quả Companies.');
      await page.locator('main').waitFor({ state: 'visible', timeout: 20000 });
      await page.waitForTimeout(1200);
      await page.mouse.wheel(0, 1500);
      await page.waitForTimeout(900);
      const links = await page.locator('main a[href*="/company/"]').evaluateAll(anchors =>
        anchors.map(a => ({ href: a.href, name: a.innerText.trim() })));
      let added = 0;
      for (const link of links) {
        const url = companyUrl(link.href);
        if (url && !found.has(url)) {
          found.set(url, { url, name: link.name || '' });
          added++;
        }
        if (found.size >= 50) break;
      }
      onProgress([...found.values()]);
      if (!added) break;
      if (number < 5 && found.size < 50) await page.waitForTimeout(1500);
    }
    return [...found.values()];
  } finally {
    await context.close().catch(() => {});
  }
}

export async function saveToHub(keyword, companies) {
  const hub = process.env.FSCOUT_HUB_URL?.replace(/\/+$/, '');
  const key = process.env.FSCOUT_API_KEY;
  if (!hub && !key) return null;
  if (!hub || !key) throw new Error('Cần cả FSCOUT_HUB_URL và FSCOUT_API_KEY để lưu vào Hub.');
  const response = await fetch(`${hub}/company-searches`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key },
    body: JSON.stringify({ keyword, companies }),
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error(`Hub trả HTTP ${response.status}: ${await response.text()}`);
  return response.json();
}
