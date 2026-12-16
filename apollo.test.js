'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findPrimaryContact } = require('./apollo');

test('khớp công ty theo LinkedIn URL, ưu tiên CEO và chỉ trả profile /in/', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.includes('/organizations/enrich')) return Response.json({ organization: {
      id: 'org-1', name: 'Animation Jobs', linkedin_url: 'https://www.linkedin.com/company/animatedjobs/'
    } });
    if (url.includes('/mixed_people/api_search')) return Response.json({ people: [
      { id: 'aaaaaaaaaaaaaaaaaaaaaaaa', title: 'Director of Sales' },
      { id: 'bbbbbbbbbbbbbbbbbbbbbbbb', title: 'Founder & CEO' }
    ] });
    if (url.endsWith('/people/bbbbbbbbbbbbbbbbbbbbbbbb')) return Response.json({ person: {
      name: 'Jane Doe', title: 'Founder & CEO', organization_id: 'org-1',
      linkedin_url: 'http://www.linkedin.com/in/jane-doe/?trk=apollo'
    } });
    throw new Error('Unexpected Apollo call: ' + url);
  };
  const contact = await findPrimaryContact({
    url: 'https://www.linkedin.com/company/animatedjobs/', name: 'Animation Jobs'
  }, 'test-key', fetchImpl);
  assert.deepEqual(contact, { name: 'Jane Doe', title: 'Founder & CEO', url: 'https://www.linkedin.com/in/jane-doe/', selection: 'ceo' });
  assert.equal(calls.length, 3);
  assert.match(calls[1].url, /organization_ids%5B%5D=org-1/);
  assert.equal(calls[0].options.headers['x-api-key'], 'test-key');
});

test('không tra người nếu Apollo trả về công ty LinkedIn khác', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return Response.json({ organization: {
      id: 'org-2', name: 'Animation Jobs', linkedin_url: 'https://www.linkedin.com/company/unrelated/'
    } });
  };
  assert.equal(await findPrimaryContact({
    url: 'https://www.linkedin.com/company/animatedjobs/', name: 'Animation Jobs'
  }, 'test-key', fetchImpl), null);
  assert.equal(calls, 1);
});

test('không có CEO thì lấy người đầu tiên có LinkedIn profile hợp lệ', async () => {
  let calls = 0;
  const fetchImpl = async url => {
    calls++;
    if (url.includes('/organizations/enrich')) return Response.json({ organization: {
      id: 'org-1', name: 'Animation Jobs', linkedin_url: 'https://www.linkedin.com/company/animatedjobs/'
    } });
    if (url.includes('/mixed_people/api_search') && url.includes('person_titles')) return Response.json({ people: [] });
    if (url.includes('/mixed_people/api_search')) return Response.json({ people: [
      { id: 'aaaaaaaaaaaaaaaaaaaaaaaa', title: 'Managing Director' },
      { id: 'bbbbbbbbbbbbbbbbbbbbbbbb', title: 'Head of Sales' }
    ] });
    if (url.endsWith('/people/aaaaaaaaaaaaaaaaaaaaaaaa')) return Response.json({ person: {
      name: 'First Person', title: 'Managing Director', organization_id: 'org-1', linkedin_url: 'https://www.linkedin.com/in/first-person/'
    } });
    throw new Error('Không được gọi người thứ hai');
  };
  assert.deepEqual(await findPrimaryContact({
    url: 'https://www.linkedin.com/company/animatedjobs/', name: 'Animation Jobs'
  }, 'test-key', fetchImpl), {
    name: 'First Person', title: 'Managing Director', url: 'https://www.linkedin.com/in/first-person/', selection: 'fallback'
  });
  assert.equal(calls, 4);
});

test('bỏ qua người không có LinkedIn URL và chọn người hợp lệ kế tiếp', async () => {
  const fetchImpl = async url => {
    if (url.includes('/organizations/enrich')) return Response.json({ organization: {
      id: 'org-1', name: 'Animation Jobs', linkedin_url: 'https://www.linkedin.com/company/animatedjobs/'
    } });
    if (url.includes('/mixed_people/api_search') && url.includes('person_titles')) return Response.json({ people: [] });
    if (url.includes('/mixed_people/api_search')) return Response.json({ people: [
      { id: 'aaaaaaaaaaaaaaaaaaaaaaaa' }, { id: 'bbbbbbbbbbbbbbbbbbbbbbbb' }
    ] });
    if (url.endsWith('/people/aaaaaaaaaaaaaaaaaaaaaaaa')) return Response.json({ person: {
      name: 'No URL', organization_id: 'org-1'
    } });
    if (url.endsWith('/people/bbbbbbbbbbbbbbbbbbbbbbbb')) return Response.json({ person: {
      name: 'Second Person', title: 'Founder', organization_id: 'org-1', linkedin_url: 'https://linkedin.com/in/second-person/'
    } });
    throw new Error('Unexpected call: ' + url);
  };
  assert.equal((await findPrimaryContact({
    url: 'https://www.linkedin.com/company/animatedjobs/', name: 'Animation Jobs'
  }, 'test-key', fetchImpl)).url, 'https://www.linkedin.com/in/second-person/');
});
