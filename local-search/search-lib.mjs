export function searchUrl(keyword, page = 1) {
  const url = new URL('https://www.linkedin.com/search/results/companies/');
  url.searchParams.set('keywords', keyword.trim());
  if (page > 1) url.searchParams.set('page', String(page));
  return url.href;
}

export function companyUrl(href) {
  try {
    const url = new URL(href, 'https://www.linkedin.com');
    if (url.protocol !== 'https:') return null;
    if (!['linkedin.com', 'www.linkedin.com'].includes(url.hostname.toLowerCase())) return null;
    const match = url.pathname.match(/^\/company\/([^/]+)\/?$/i);
    if (!match) return null;
    const slug = decodeURIComponent(match[1]).trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(slug)) return null;
    return `https://www.linkedin.com/company/${slug}/`;
  } catch { return null; }
}

