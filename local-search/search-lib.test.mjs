import test from 'node:test';
import assert from 'node:assert/strict';
import { companyUrl, searchUrl } from './search-lib.mjs';

test('tạo URL tìm Companies có keyword và phân trang', () => {
  assert.equal(searchUrl('Acme & Co', 2), 'https://www.linkedin.com/search/results/companies/?keywords=Acme+%26+Co&page=2');
});

test('chỉ nhận URL company LinkedIn và bỏ tracking', () => {
  assert.equal(companyUrl('https://www.linkedin.com/company/acme/?trk=search'), 'https://www.linkedin.com/company/acme/');
  assert.equal(companyUrl('/company/acme/'), 'https://www.linkedin.com/company/acme/');
  assert.equal(companyUrl('https://evil.example/company/acme/'), null);
  assert.equal(companyUrl('https://www.linkedin.com/in/jane/'), null);
  assert.equal(companyUrl('http://www.linkedin.com/company/acme/'), null);
});
