import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { scanWithRetry, userFacingError } from './retry-scan.mjs';

test('thử lại lỗi kết nối rồi trả kết quả profile', async () => {
  let attempts = 0;
  const waits = [];
  const result = await scanWithRetry('https://www.linkedin.com/in/example/', async () => {
    if (++attempts < 3) throw new Error('page.goto: net::ERR_CONNECTION_RESET');
    return { name: 'Example' };
  }, { wait: ms => { waits.push(ms); } });
  assert.deepEqual(result, { name: 'Example' });
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [2000, 4000]);
});

test('báo lỗi dễ hiểu sau ba lần và không thử lại lỗi đăng nhập', async () => {
  let attempts = 0;
  await assert.rejects(scanWithRetry('url', async () => {
    attempts++;
    throw new Error('page.goto: net::ERR_CONNECTION_RESET');
  }, { wait: () => {} }), /Không kết nối được LinkedIn sau 3 lần thử/);
  assert.equal(attempts, 3);
  await assert.rejects(scanWithRetry('url', async () => {
    attempts++;
    throw new Error('LinkedIn yêu cầu đăng nhập hoặc xác minh lại trên Mac.');
  }, { wait: () => {} }), /LinkedIn yêu cầu đăng nhập/);
  assert.equal(attempts, 4);
  assert.equal(userFacingError(new Error('page.goto: TimeoutError: timeout 45000ms exceeded')), 'LinkedIn phản hồi quá lâu. Hãy thử lại sau.');
});
