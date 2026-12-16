import { chromium } from 'playwright';
import { resolve } from 'node:path';

const profileDir = resolve(process.env.FSCOUT_BROWSER_PROFILE || '.browser-profile');

export function parseExperienceText(text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const experience = [];
  for (let i = 2; i < lines.length; i++) {
    const line = lines[i];
    if (!/^(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+)?(?:19|20)\d{2}\s*[-–]\s*(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+)?(?:(?:19|20)\d{2}|Present|Hiện tại)/i.test(line)) continue;
    const rawTitle = lines[i - 2];
    const company = lines[i - 1].split(/\s[·•]\s/)[0].trim();
    const title = rawTitle.split(/\s[—–]\s/)[0].trim();
    if (!title || !company || /^(experience|kinh nghiệm)$/i.test(title)) continue;
    const [dates, ...duration] = line.split(/\s[·•]\s/);
    experience.push({ title, company, dates, duration: duration.join(' · ') });
    if (experience.length === 30) break;
  }
  return experience.filter((item, index, all) => all.findIndex(other => other.title === item.title && other.company === item.company && other.dates === item.dates) === index);
}

export async function scanProfile(url) {
  const context = await chromium.launchPersistentContext(profileDir, { headless: false });
  try {
    const page = context.pages()[0] || await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.locator('main h1, main h2').first().waitFor({ state: 'visible', timeout: 20000 });
    const path = new URL(page.url()).pathname;
    if (!path.startsWith('/in/')) throw new Error('LinkedIn yêu cầu đăng nhập hoặc xác minh lại trên Mac.');
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, 1200);
      await page.waitForTimeout(700);
    }
    const profileUrl = page.url().split('?')[0];
    const data = await page.locator('main').evaluate(main => {
      const clean = value => (value || '').replace(/\s+/g, ' ').trim();
      const sections = [...main.querySelectorAll('section')];
      const findSection = title => sections.find(section => {
        const heading = section.querySelector('h2');
        return heading && clean(heading.textContent).toLowerCase() === title;
      });
      const nameHeading = main.querySelector('h1, h2');
      const top = nameHeading?.closest('section') || main;
      const topLines = (top.innerText || '').split('\n').map(clean).filter(Boolean);
      const name = clean(nameHeading?.textContent);
      const headline = topLines.find((line, index) => index > topLines.indexOf(name) && !/^(·|contact info|connections?|followers?|follow|message|more)/i.test(line)) || '';
      const about = clean(findSection('about')?.querySelector('.inline-show-more-text, .display-flex.ph5.pv3, .pv-shared-text-with-see-more')?.textContent || findSection('about')?.innerText?.replace(/^About\s*/i, ''));
      const experienceSection = findSection('experience');
      const experience = [...(experienceSection?.querySelectorAll('li.artdeco-list__item') || [])]
        .filter(li => !li.closest('li.artdeco-list__item li.artdeco-list__item'))
        .slice(0, 20)
        .map(li => {
          const lines = (li.innerText || '').split('\n').map(clean).filter(Boolean);
          return { title: lines[0] || '', company: lines[1] || '', dates: lines.find(line => /\b(19|20)\d{2}\b|Present|hiện tại/i.test(line)) || '', duration: '' };
        }).filter(item => item.title);
      const connections = topLines.find(line => /\bconnections?\b/i.test(line)) || '';
      return { name, headline, connections, about, experience };
    });
    if (!data.name) throw new Error('Không đọc được tên profile LinkedIn.');
    try {
      const detailsUrl = profileUrl.replace(/\/+$/, '') + '/details/experience/';
      await page.goto(detailsUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      if (page.url().startsWith(detailsUrl)) {
        await page.getByText('Experience', { exact: true }).first().waitFor({ state: 'visible', timeout: 10000 });
        for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 1200); await page.waitForTimeout(500); }
        const detailsText = await page.locator('main').innerText();
        const detailedExperience = parseExperienceText(detailsText);
        if (detailedExperience.length) data.experience = detailedExperience;
      }
    } catch (error) {
      console.warn('Không đọc được trang Experience:', error.message);
    }
    return { url: profileUrl, ...data };
  } finally {
    await context.close().catch(() => {});
  }
}
