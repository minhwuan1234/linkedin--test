const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export function isTransientNavigationError(error) {
  return /net::ERR_(?:CONNECTION_RESET|CONNECTION_CLOSED|NETWORK_CHANGED|TIMED_OUT)/i.test(String(error?.message || ''));
}

export function userFacingError(error, task = 'profile') {
  const message = String(error?.message || error || '');
  if (/LinkedIn yêu cầu đăng nhập|Không đọc được tên profile/.test(message)) return message;
  if (/đang được dùng|already in use|SingletonLock/i.test(message)) return 'Phiên LinkedIn đang mở ở cửa sổ khác. Hãy đóng cửa sổ đó rồi thử lại.';
  if (/net::ERR_|Kết nối LinkedIn bị ngắt|Failed to fetch/i.test(message)) return 'Không kết nối được LinkedIn. Kiểm tra mạng trên Mac rồi thử lại.';
  if (/TimeoutError|timeout|timed out/i.test(message)) return 'LinkedIn phản hồi quá lâu. Hãy thử lại sau.';
  return task === 'search' ? 'Không tìm được công ty trên LinkedIn. Hãy thử lại.' : 'Không quét được profile LinkedIn. Hãy thử lại.';
}

export async function scanWithRetry(url, scan, { wait = pause, onRetry = () => {} } = {}) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { return await scan(url); }
    catch (error) {
      if (!isTransientNavigationError(error)) throw error;
      if (attempt === 3) throw new Error('Không kết nối được LinkedIn sau 3 lần thử. Kiểm tra mạng trên Mac rồi thử lại.', { cause: error });
      onRetry(attempt, error);
      await wait(attempt * 2000);
    }
  }
}
