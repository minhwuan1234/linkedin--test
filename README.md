# F.Scout Hub và bước tìm Companies

Repo gồm hai tiến trình riêng:

- `server.js` là F.Scout Hub, chạy trên Railway. Giữ nguyên `/scan`, `/jobs`, `/worker/*` cho hàng đợi quét **profile**.
- `local-search/` là UI và Playwright Chromium, chạy trên Mac có phiên LinkedIn đã lưu. Railway không chạy trình duyệt này.

## Hub trên Railway

Deploy từ thư mục gốc với `npm start`. Đặt `API_KEY`, `WORKER_KEY`, và cấu hình volume bền vững cho `DATA_DIR` nếu cần giữ kết quả sau khi Railway khởi động lại. Hub lưu kết quả company trong cùng `state.json` với jobs.

API mới (cần header `x-api-key`):

- `POST /company-searches` với `{ "keyword": "Acme", "companies": [{ "url": "https://www.linkedin.com/company/acme/", "name": "Acme" }] }`.
- `GET /company-searches` liệt kê các lượt tìm.
- `GET /company-searches/:id` lấy keyword và danh sách company của một lượt.

Company URL không được đưa vào `/scan`. Bước 2 có thể đọc các lượt tìm company từ endpoint mới; chỉ khi có URL profile `/in/...` mới gửi sang `/scan`.

## Tìm Companies trên Mac

Yêu cầu Node.js 20+. Trong `local-search/`:

```bash
npm ci
npx playwright install chromium
npm run login
```

Đăng nhập LinkedIn trong Chromium rồi đóng cửa sổ. Phiên đăng nhập nằm trong `local-search/.browser-profile/` và được bỏ qua bởi Git. Sau đó chạy:

```bash
npm run ui
```

Để dùng phiên đã lưu trong prototype cũ, đặt `FSCOUT_BROWSER_PROFILE` thành đường dẫn tuyệt đối tới thư mục `step1-linkedin-search/.browser-profile` khi chạy `npm run ui`. Hãy đóng Chromium của prototype cũ trước khi dùng cùng profile.

Mở `http://127.0.0.1:4173`, nhập keyword rồi nhấn Enter. Kết quả hiển thị ngay trong UI. Nếu muốn tự động lưu kết quả lên Hub, đặt `FSCOUT_HUB_URL` và `FSCOUT_API_KEY` trước khi chạy UI, ví dụ:

```bash
FSCOUT_HUB_URL="https://your-hub.example" FSCOUT_API_KEY="your-key" npm run ui
```

Nếu chưa đặt hai biến này, UI vẫn tìm và hiển thị kết quả local. LinkedIn có thể thay đổi giao diện hoặc yêu cầu xác minh phiên đăng nhập; khi đó hãy đăng nhập lại bằng `npm run login`.
