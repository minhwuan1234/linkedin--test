'use strict';

const API = 'https://api.apollo.io/api/v1';

function companyUrl(value) {
  try {
    const url = new URL(value);
    const slug = url.pathname.match(/^\/company\/([a-z0-9_-]+)\/?$/i)?.[1];
    return url.protocol === 'https:' && ['linkedin.com', 'www.linkedin.com'].includes(url.hostname.toLowerCase()) && slug
      ? `https://www.linkedin.com/company/${slug.toLowerCase()}/` : null;
  } catch { return null; }
}

function profileUrl(value) {
  try {
    const url = new URL(value);
    const slug = url.pathname.match(/^\/in\/([a-z0-9_%-]+)\/?$/i)?.[1];
    return ['http:', 'https:'].includes(url.protocol) && ['linkedin.com', 'www.linkedin.com'].includes(url.hostname.toLowerCase()) && slug
      ? `https://www.linkedin.com/in/${slug}/` : null;
  } catch { return null; }
}

function rank(person) {
  const title = String(person.title || '').toLowerCase();
  if (!/\bceo\b|chief executive officer/.test(title)) return Infinity;
  return /founder|co-founder/.test(title) ? 0 : 1;
}

async function apolloRequest(path, key, fetchImpl, options = {}) {
  const response = await fetchImpl(API + path, {
    ...options,
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-api-key': key, ...options.headers },
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error(`Apollo trả HTTP ${response.status}`);
  return response.json();
}

async function findPrimaryContact(company, key, fetchImpl = fetch) {
  if (!key) throw new Error('Chưa cấu hình APOLLO_API_KEY');
  const url = companyUrl(company?.url);
  if (!url) throw new Error('URL công ty không hợp lệ');
  const query = new URLSearchParams({ linkedin_url: url });
  if (company.name) query.set('name', company.name);
  const organization = (await apolloRequest(`/organizations/enrich?${query}`, key, fetchImpl)).organization;
  if (!organization?.id) return null;
  const apolloCompanyUrl = companyUrl(organization.linkedin_url);
  if (apolloCompanyUrl && apolloCompanyUrl !== url) return null;
  if (!apolloCompanyUrl && organization.name?.trim().toLowerCase() !== company.name?.trim().toLowerCase()) return null;

  const search = new URLSearchParams({ per_page: '25', page: '1' });
  search.append('organization_ids[]', organization.id);
  search.append('person_titles[]', 'CEO');
  search.append('person_titles[]', 'Chief Executive Officer');
  search.set('include_similar_titles', 'false');
  const details = new Map();
  async function firstUsable(people, ceoOnly) {
    for (const candidate of people) {
      if (!/^[a-f0-9]{24}$/i.test(candidate.id || '')) continue;
      if (!details.has(candidate.id)) details.set(candidate.id, (await apolloRequest(`/people/${candidate.id}`, key, fetchImpl)).person);
      const person = details.get(candidate.id);
      if (!person || (person.organization_id && person.organization_id !== organization.id)) continue;
      if (ceoOnly && !Number.isFinite(rank(person))) continue;
      const linkedinUrl = profileUrl(person.linkedin_url);
      if (!linkedinUrl) continue;
      return {
        name: String(person.name || [person.first_name, person.last_name].filter(Boolean).join(' ')).trim().slice(0, 200),
        title: String(person.title || '').trim().slice(0, 200),
        url: linkedinUrl,
        selection: ceoOnly ? 'ceo' : 'fallback'
      };
    }
    return null;
  }
  const ceoPeople = (await apolloRequest(`/mixed_people/api_search?${search}`, key, fetchImpl, { method: 'POST', body: '{}' })).people || [];
  const ceo = await firstUsable(ceoPeople.filter(person => Number.isFinite(rank(person))).sort((a, b) => rank(a) - rank(b)), true);
  if (ceo) return ceo;
  const generalSearch = new URLSearchParams({ per_page: '25', page: '1' });
  generalSearch.append('organization_ids[]', organization.id);
  const people = (await apolloRequest(`/mixed_people/api_search?${generalSearch}`, key, fetchImpl, { method: 'POST', body: '{}' })).people || [];
  return firstUsable(people, false);
}

module.exports = { findPrimaryContact, profileUrl, rank };
