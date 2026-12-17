# F.Scout Hub và bước tìm Companies

Repo gồm hai tiến trình riêng:

- `server.js` là F.Scout Hub và UI ở `/`, chạy trên Railway. Giữ `/scan`, `/jobs`, `/worker/*` cho hàng đợi quét **profile**.
- `local-search/` là UI và Playwright Chromium, chạy trên Mac có phiên LinkedIn đã lưu. Railway không chạy trình duyệt này.

## Hub trên Railway

Deploy từ thư mục gốc với `npm start`. Đặt `API_KEY`, `WORKER_KEY`, `APOLLO_API_KEY` và `DATABASE_URL` trên service Railway. Hub dùng PostgreSQL khi có `DATABASE_URL`; chế độ file `DATA_DIR/state.json` chỉ dành cho chạy local. Railway tham chiếu biến `DATABASE_URL` từ service Postgres trong cùng project. Các lượt cũ trong file không được nhập vào Postgres; database bắt đầu lưu từ khi tính năng này được bật.

Postgres tạo bốn bảng:

- `fscout_searches`: keyword, thời điểm, trạng thái, tiến độ Apollo/scan, công ty nguồn và công ty gợi ý, người liên hệ tìm được.
- `fscout_company_searches`: kết quả tìm LinkedIn Companies và các URL trong **People also viewed**.
- `fscout_scan_jobs`: URL profile, trạng thái từng item, tên, headline, connections, About, Experience, lỗi, callback và thời điểm xử lý.
- `fscout_app_state`: trạng thái tạm dừng và thông tin worker.

Mỗi bảng lưu thêm `payload jsonb` để giữ cấu trúc kết quả đầy đủ cho API. Khóa API, khóa worker, Apollo key và phiên đăng nhập LinkedIn không được lưu trong các bảng này. API `/health` báo `storage: "postgres"` khi kết nối database thành công.

## Kết nối từ tool khác

OpenAPI: `GET https://linkedin-test-production-8d047489.up.railway.app/openapi.json`. Các endpoint `/v1/*` yêu cầu header `x-api-key` chứa biến `API_KEY` của Railway. Chỉ dùng key từ backend của tool tích hợp; không nhúng vào JavaScript chạy trong trình duyệt. `WORKER_KEY` chỉ dành cho worker Mac, còn `APOLLO_API_KEY` chỉ dùng nội bộ Hub.

```bash
curl -X POST 'https://linkedin-test-production-8d047489.up.railway.app/v1/searches' \
  -H "x-api-key: $FSCOUT_API_KEY" -H 'content-type: application/json' \
  -d '{"keyword":"animation"}'
```

API trả `202` với `id`, `queuePosition` và `statusUrl`. Nhiều keyword được xếp hàng theo thứ tự gửi; worker xử lý xong lượt hiện tại (tìm công ty, Apollo và quét profile) mới nhận lượt tiếp theo. Gọi `GET statusUrl` với cùng header cho đến khi `active: false`; khi đang chờ, phản hồi có `phase: "queued"` và `queuePosition`. Kết quả gồm danh sách company, người liên hệ, `scanBatch` và dữ liệu quét của từng profile. `GET /v1/searches` liệt kê các lượt tìm.

Tool tích hợp có thể gọi `GET /v1/status` để xem Hub đang `idle`, `busy`, `waiting_for_worker`, `paused` hay `degraded`, cùng trạng thái worker, số lượt tìm và profile đang chờ. `GET /v1/searches/:id` có `stage` thể hiện bước hiện tại (`queued`, `searching_companies`, `finding_contacts`, `scanning_profiles`, `completed`, `completed_with_errors`, `failed`) và `progress` với số công ty, contact và profile đã xử lý. `GET /v1/scans/:id` có `active` và `progress` cho job quét trực tiếp. Tool nên dùng `active` để biết khi nào dừng polling và `stage` để hiển thị bước đang chạy. Các endpoint này yêu cầu header `x-api-key`.

Tool đã có URL `/in/...` có thể gọi `POST /v1/scans` với `{ "profiles": ["https://www.linkedin.com/in/example/"], "label": "batch name" }`, rồi đọc `statusUrl` hoặc tải `csvUrl` trong phản hồi. `callbackUrl` và `callbackEach` là tùy chọn nếu tool muốn Hub POST kết quả về endpoint của mình. Các URL trùng trong cùng job được bỏ qua. Company URL `/company/...` không hợp lệ cho endpoint quét profile.

Worker trên Mac phải online để tìm LinkedIn và quét profile. Kết quả mới trong Postgres vẫn còn sau khi app Railway deploy hoặc restart.

Mở URL Railway ở `/` để dùng UI một ô keyword. Khi submit, Hub tạo yêu cầu tìm kiếm. Nếu đang có lượt khác, UI báo vị trí trong hàng chờ. Worker trên Mac lấy yêu cầu bằng `WORKER_KEY`, dùng Chromium với phiên LinkedIn local rồi gửi kết quả về Hub. UI tự cập nhật khi xong.
Sidebar bên trái hiển thị lịch sử các lượt tìm kiếm đã được lưu từ khi bật database: keyword, thời gian, tên công ty, số profile đã quét và tên/headline của profile. Chọn một lượt để mở lại đầy đủ kết quả công ty và dữ liệu profile (About, Experience, v.v.). Trên mobile, dùng nút **Lịch sử** để mở sidebar. `GET /api/history?offset=0&limit=20` cung cấp danh sách tóm tắt; `GET /api/status?id=...` cung cấp chi tiết. Theo lựa chọn của chủ dự án, History và chi tiết trên UI công khai cho bất kỳ ai có URL Railway; các endpoint `/v1/*` vẫn yêu cầu `x-api-key`.
Worker chỉ đọc trang kết quả Companies đầu tiên, sau đó mở tuần tự từng trang company tìm thấy. Trên mỗi trang, worker lấy tên, URL và các company URL trong mục **People also viewed** rồi gửi kết quả về Hub. Các công ty được gợi ý chỉ được lưu kèm công ty nguồn, không tự động mở tiếp.
Trong UI kết quả, công ty từ trang tìm kiếm và công ty từ **People also viewed** đều được trình bày thành các thẻ ngang hàng, mỗi URL công ty chỉ xuất hiện một lần. Dữ liệu gốc trong API vẫn giữ quan hệ gợi ý để các tool tích hợp có thể dùng khi cần.

API mới (cần header `x-api-key`):

- `POST /company-searches` với `{ "keyword": "Acme", "companies": [{ "url": "https://www.linkedin.com/company/acme/", "name": "Acme", "suggestedCompanies": [{ "url": "https://www.linkedin.com/company/example/", "name": "Example" }] }] }`.
- `GET /company-searches` liệt kê các lượt tìm.
- `GET /company-searches/:id` lấy keyword và danh sách company của một lượt.

Company URL không được đưa vào `/scan`. Chỉ URL profile `/in/...` của người liên hệ được đưa vào hàng đợi quét.

## Tìm người liên hệ qua Apollo

Đặt `APOLLO_API_KEY` trong **Variables** của service Railway `linkedin--test` ở môi trường `production`. Không ghi key vào Git hoặc UI. Sau một lần submit keyword, worker Mac tìm Companies và `People also viewed`; Hub tự tra Apollo cho **tất cả công ty không trùng URL**. Mỗi công ty nhận tối đa **một người liên hệ**: ưu tiên CEO; nếu không tìm được CEO có LinkedIn URL hợp lệ thì lấy người đầu tiên có profile hợp lệ trong trang kết quả Apollo đầu tiên. Hub tự tạo một job quét cho các profile tìm được, bỏ URL trùng. Worker Mac dùng phiên LinkedIn local để mở từng profile, lấy tên, headline, connections, about và experience rồi gửi về Hub. UI hiển thị tiến độ và kết quả quét trong cùng lượt tìm kiếm.

Tạo key trong Apollo tại **Settings → Integrations → API Keys → Create new key**. Chọn key loại **Private** và cấp quyền cho `organizations/enrich`, `mixed_people/api_search`, và `people/show`. Xem hướng dẫn: https://knowledge.apollo.io/hc/en-us/articles/4416173158541-Automate-Your-GTM-with-Apollo-API

Apollo có thể tính credit cho các lượt lấy thông tin công ty và từng người. Khi chưa có CEO hoặc profile hợp lệ, Hub có thể thử nhiều người trong trang kết quả đầu tiên nên chi phí tùy số người được kiểm tra. Hub xử lý tuần tự và lưu kết quả dưới công ty nguồn. `GET /api/status?id=...` trả tiến độ `contactBatch` và người liên hệ của từng công ty. Nếu thiếu `APOLLO_API_KEY`, Hub vẫn trả kết quả Companies kèm lỗi cấu hình Apollo.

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
Nếu LinkedIn ngắt kết nối khi mở profile, worker thử lại tối đa ba lần rồi mới báo lỗi. Các lỗi gửi về UI được viết thành câu ngắn dễ hiểu. Worker ghi lỗi kỹ thuật trong Terminal để chẩn đoán khi cần. Sau khi cập nhật mã worker trên Mac, cần khởi động lại `npm run worker` để dùng cách xử lý mới.
Worker chờ ít nhất 5 giây sau khi hoàn tất một profile trước khi mở profile tiếp theo. Khoảng nghỉ này áp dụng cho cả profile quét thành công và profile báo lỗi.

Mở `http://127.0.0.1:4173`, nhập keyword rồi nhấn Enter. Kết quả hiển thị ngay trong UI. Nếu muốn tự động lưu kết quả lên Hub, đặt `FSCOUT_HUB_URL` và `FSCOUT_API_KEY` trước khi chạy UI, ví dụ:

```bash
FSCOUT_HUB_URL="https://your-hub.example" FSCOUT_API_KEY="your-key" npm run ui
```

Nếu chưa đặt hai biến này, UI vẫn tìm và hiển thị kết quả local. LinkedIn có thể thay đổi giao diện hoặc yêu cầu xác minh phiên đăng nhập; khi đó hãy đăng nhập lại bằng `npm run login`.
