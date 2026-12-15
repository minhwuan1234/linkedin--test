# F.Scout Hub và bước tìm Companies

Repo gồm hai tiến trình riêng:

- `server.js` là F.Scout Hub và UI ở `/`, chạy trên Railway. Giữ `/scan`, `/jobs`, `/worker/*` cho hàng đợi quét **profile**.
- `local-search/` là UI và Playwright Chromium, chạy trên Mac có phiên LinkedIn đã lưu. Railway không chạy trình duyệt này.

## Hub trên Railway

Deploy từ thư mục gốc với `npm start`. Đặt `API_KEY`, `WORKER_KEY`, `APOLLO_API_KEY`, và cấu hình volume bền vững cho `DATA_DIR` nếu cần giữ kết quả sau khi Railway khởi động lại. Hub lưu kết quả company trong cùng `state.json` với jobs.

Mở URL Railway ở `/` để dùng UI một ô keyword. Khi submit, Hub tạo yêu cầu tìm kiếm. Worker trên Mac lấy yêu cầu bằng `WORKER_KEY`, dùng Chromium với phiên LinkedIn local rồi gửi kết quả về Hub. UI tự cập nhật khi xong.
Worker chỉ đọc trang kết quả Companies đầu tiên, sau đó mở tuần tự từng trang company tìm thấy. Trên mỗi trang, worker lấy tên, URL và các company URL trong mục **People also viewed** rồi gửi kết quả về Hub. Các công ty được gợi ý chỉ được lưu kèm công ty nguồn, không tự động mở tiếp.

API mới (cần header `x-api-key`):

- `POST /company-searches` với `{ "keyword": "Acme", "companies": [{ "url": "https://www.linkedin.com/company/acme/", "name": "Acme", "suggestedCompanies": [{ "url": "https://www.linkedin.com/company/example/", "name": "Example" }] }] }`.
- `GET /company-searches` liệt kê các lượt tìm.
- `GET /company-searches/:id` lấy keyword và danh sách company của một lượt.

Company URL không được đưa vào `/scan`. Chỉ URL profile `/in/...` của CEO được đưa vào hàng đợi quét.

## Tìm CEO qua Apollo

Đặt `APOLLO_API_KEY` trong **Variables** của service Railway `linkedin--test` ở môi trường `production`. Không ghi key vào Git hoặc UI. Sau một lần submit keyword, worker Mac tìm Companies và `People also viewed`; Hub tự tra Apollo cho **tất cả công ty không trùng URL** rồi hiển thị tối đa **một CEO** với LinkedIn profile URL dạng `/in/...` cho mỗi công ty. Hub tự tạo một job quét cho các CEO tìm được, bỏ URL trùng. Worker Mac dùng phiên LinkedIn local để mở từng profile, lấy tên, headline, connections, about và experience rồi gửi về Hub. UI hiển thị tiến độ và kết quả quét trong cùng lượt tìm kiếm.

Tạo key trong Apollo tại **Settings → Integrations → API Keys → Create new key**. Chọn key loại **Private** và cấp quyền cho `organizations/enrich`, `mixed_people/api_search`, và `people/show`. Xem hướng dẫn: https://knowledge.apollo.io/hc/en-us/articles/4416173158541-Automate-Your-GTM-with-Apollo-API

Apollo tính 1 credit cho company enrichment và 1 credit cho get complete person info; people search không tốn credit. Lượt tìm có thể dùng tối đa khoảng 2 credits cho mỗi công ty không trùng URL. Hub xử lý tuần tự và lưu kết quả dưới công ty nguồn. `GET /api/status?id=...` trả tiến độ `contactBatch` và CEO của từng công ty. Nếu thiếu `APOLLO_API_KEY`, Hub vẫn trả kết quả Companies kèm lỗi cấu hình Apollo.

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

Để phục vụ UI Railway, chạy worker trên Mac với `FSCOUT_WORKER_KEY` bằng đúng `WORKER_KEY` của Railway:

```bash
FSCOUT_HUB_URL="https://your-hub.example" FSCOUT_WORKER_KEY="your-worker-key" npm run worker
```

Đặt thêm `FSCOUT_BROWSER_PROFILE` nếu dùng phiên prototype cũ. Mac cần bật và giữ worker chạy để tìm kiếm và quét profile từ UI Railway hoàn tất. Không chạy hai worker cùng dùng một `.browser-profile` vì Chromium chỉ cho một tiến trình mở profile đó tại một thời điểm. Có thể xem job và CSV qua `/jobs/:id` và `/jobs/:id/csv` với `x-api-key`.

Mở `http://127.0.0.1:4173`, nhập keyword rồi nhấn Enter. Kết quả hiển thị ngay trong UI. Nếu muốn tự động lưu kết quả lên Hub, đặt `FSCOUT_HUB_URL` và `FSCOUT_API_KEY` trước khi chạy UI, ví dụ:

```bash
FSCOUT_HUB_URL="https://your-hub.example" FSCOUT_API_KEY="your-key" npm run ui
```

Nếu chưa đặt hai biến này, UI vẫn tìm và hiển thị kết quả local. LinkedIn có thể thay đổi giao diện hoặc yêu cầu xác minh phiên đăng nhập; khi đó hãy đăng nhập lại bằng `npm run login`.
