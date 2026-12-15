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

    await page.goto(searchUrl(keyword), { waitUntil: 'domcontentloaded' });
    if (!page.url().includes('/search/results/companies/'))
      throw new Error('LinkedIn không mở được trang kết quả Companies.');
    await page.locator('main').waitFor({ state: 'visible', timeout: 20000 });
    const candidates = new Map();
    for (let pass = 0; pass < 5; pass++) {
      const links = await page.locator('main a[href*="/company/"]').evaluateAll(anchors =>
        anchors.map(a => ({ href: a.href, name: a.innerText.trim() })));
      for (const link of links) {
        const url = companyUrl(link.href);
        if (url && !candidates.has(url)) candidates.set(url, { url, name: link.name || '' });
      }
      await page.mouse.wheel(0, 1500);
      await page.waitForTimeout(900);
    }

    const companies = [];
    for (const company of candidates.values()) {
      await page.goto(company.url, { waitUntil: 'domcontentloaded' });
      if (!companyUrl(page.url())) throw new Error('LinkedIn yêu cầu đăng nhập lại khi mở trang company.');
      const name = await page.locator('main h1').first().textContent({ timeout: 10000 }).catch(() => null);
      const cleanName = (name || company.name).split(/\r?\n/).map(line => line.trim()).find(Boolean) || company.url;
      const suggestedCompanies = [];
      const suggestions = page.getByText('People also viewed', { exact: true }).first();
      if (await suggestions.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false)) {
        const links = await suggestions.locator('xpath=../..').locator('a[href*="/company/"]').evaluateAll(anchors =>
          anchors.map(a => ({ href: a.href, name: a.innerText.trim().split(/\r?\n/).map(line => line.trim()).find(Boolean) || '' })));
        const seen = new Set();
        for (const link of links) {
          const url = companyUrl(link.href);
          if (!url || url === company.url || seen.has(url) || !link.name || link.name === 'Show all') continue;
          seen.add(url);
          suggestedCompanies.push({ url, name: link.name });
        }
      }
      companies.push({ url: company.url, name: cleanName, suggestedCompanies });
      onProgress([...companies]);
      await page.waitForTimeout(1000);
    }
    return companies;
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
