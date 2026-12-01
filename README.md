# iFinance

Ứng dụng quản lý tài chính gia đình với VND làm tiền tệ mặc định. Bản Workers dùng Hono, TypeScript, D1, Queues và Durable Objects. Giao dịch ngân hàng được nhập tay. CSV hỗ trợ nhập hàng loạt.

## Chạy ở máy local

Dùng Node.js 24 LTS và npm.

```sh
npm ci
npm run db:migrate:mirror
npm run bootstrap:admin:mirror
npm run dev:mirror
```

Mở [http://127.0.0.1:8788](http://127.0.0.1:8788) và đăng nhập bằng email và mật khẩu vừa chọn. Chạy lệnh tạo chủ nhà một lần cho mỗi DB local mới. Chủ nhà tạo các tài khoản còn lại tại **Settings → Members**.

Wrangler lưu D1 của bản mirror trong `.wrangler/mirror`. Bản dev trước dùng `.wrangler/state`. Mỗi bản nháp CSV chứa dữ liệu từng dòng để xem trước, ghép cột, sửa và tiếp tục nhập. Chủ nhà tạo và tải lại bản ZIP từ trang xuất dữ liệu. Các bước đối chiếu và phần còn lệch được ghi trong [bảng parity](docs/migration-parity.md).

Chạy `npm run check` để kiểm tra kiểu và chạy Vitest trong Workers runtime. `npm run build` build frontend và đóng gói Worker ở chế độ dry-run.

Logo nằm tại `public/ifinance-logo.svg` và được phục vụ cùng Worker assets.

Để kích hoạt Cron trong khi `npm run dev:mirror` đang chạy:

```sh
curl 'http://127.0.0.1:8788/cdn-cgi/local/scheduled'
```

## OpenAI

Hai hành động quy tắc dùng OpenAI là tự phân loại giao dịch và nhận diện người bán. Chúng xuất hiện khi Worker có binding `OPENAI_API_KEY` từ Cloudflare Secrets Store. Biến `OPENAI_MODEL` mặc định là `gpt-6-luna`. Các chức năng tài chính chính chạy ở local trước khi gắn binding. Kiểm thử OpenAI dùng phản hồi giả lập.

Cấu hình Wrangler hiện tại dùng ID D1 mẫu cho local. Tài nguyên và địa chỉ Cloudflare sẽ được cấu hình khi triển khai.

## Nguồn và giấy phép

iFinance được phát triển từ Maybe Finance, độc lập với Maybe Finance Inc. Mã nguồn được phát hành theo [AGPLv3](LICENSE). Mã Rails và fixture được giữ làm tài liệu đối chiếu trong quá trình chuyển đổi. Các lệnh npm ở trên là đường chạy bản Workers.
