import { chromium } from 'playwright';
import { resolve } from 'node:path';

const profileDir = resolve(process.env.FSCOUT_BROWSER_PROFILE || '.browser-profile');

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
    return { url: page.url().split('?')[0], ...data };
  } finally {
    await context.close().catch(() => {});
  }
}
