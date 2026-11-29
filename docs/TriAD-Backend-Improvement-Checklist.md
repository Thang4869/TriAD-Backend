# TriAD Backend — Work Checklist

**Cập nhật:** 2026-11-30 (đối chiếu trạng thái GitHub, CI artifacts và kiểm tra local repository) · **Phạm vi:** chỉ những việc **chưa xong / đang làm / cần nghiệm thu**. Đây là checklist điều hành duy nhất, không phải báo cáo điểm số. Đã hoàn thành thì xóa dòng khỏi file sau khi có bằng chứng, giữ lịch sử trong GitHub Issues/PRs/Actions.

**Trạng thái:** `[ ]` Chưa hoàn thành · `[~]` Đang làm / đã có code nhưng thiếu nghiệm thu · `[B]` Cần môi trường, dữ liệu hoặc quyết định bổ sung. Không tự chuyển sang hoàn thành chỉ vì CI xanh. Trong lúc chờ staging cloud, có thể thực hiện `production-like` trên máy cá nhân (Docker Compose) và ghi chính xác loại môi trường.

## Làm tiếp — Release và portfolio evidence

**Thứ tự tiếp theo:** release hygiene (#149) → portfolio/demo evidence (#150). Issue #141 đã hoàn tất nghiệm thu hosted OTLP ingestion/trace visibility ngày 25/11/2026; Issue #143 đã đóng sau khi hoàn tất scope backup/cutover/restore cho demo miễn phí. Các issue đã đóng được theo dõi tại GitHub, không giữ lại như công việc đang mở trong checklist này. Proxy/Redis #140, crash/retry #84, production Compose #102 và Cookie/CSRF #90 đã có bằng chứng nghiệm thu; xem OPERATIONS.md.

- [~] **Nghiệm thu môi trường còn lại:** Cookie/CSRF #90 đã nghiệm thu trên HTTPS (5/5 Playwright thực tế, không skipped); Cloudinary upload acceptance passed on 24 Oct; post-cutover Neon encrypted backup và disposable restore đã PASS ngày 21 Nov; hosted OTLP traces của `triad-api-staging` đã được Grafana Cloud nhận và xác minh ngày 25 Nov. Gói Free không chứng minh độ bền Redis queue, worker liên tục, PITR hoặc RTO/RPO được bảo đảm. [Bằng chứng staging và giới hạn hiện tại](OPERATIONS.md#deployed-staging-evidence--2026-10-22).

## Bằng chứng đã nghiệm thu

Issue [#141 — Dependency/config and hosted observability](https://github.com/Thang4869/TriAD-Backend/issues/141) đã hoàn tất scope nghiệm thu: Grafana Cloud nhận traces từ `triad-api-staging`; Grafana Explore hiển thị HTTP server spans và child network spans, đã kiểm tra quan hệ parent/child và duration ngày 25/11/2026. Đây không phải bằng chứng production SLO hoặc toàn bộ tracing coverage. [Chi tiết](OTEL_STAGING_ACCEPTANCE.md).

Đã nghiệm thu/đóng: [Backend #90](https://github.com/Thang4869/TriAD-Backend/issues/90) và [Frontend #23](https://github.com/Thang4869/TriAD-12/issues/23). Source-only cookie/CSRF: backend PR #217–#219; live Render `dep-dbdm9n8ae00c738mhi10` (`d986ced`) và frontend Vercel (`7e345a3`). [Playwright trên HTTPS thật #39967055295](https://github.com/Thang4869/TriAD-12/actions/runs/39967055295) **5/5 PASS, 0 SKIPPED**, cả 3 jobs PASS; nội dung và giới hạn nghiệm thu [ghi tại OPERATIONS.md](OPERATIONS.md#deployed-https-cookie-and-csrf-acceptance--2026-10-23). Bằng chứng gate proxy, Redis outage và nghiệm thu lại cookie sau rollout được ghi trong mục 24/10/2026 tại OPERATIONS.md.

## OAuth — Google trước, Facebook sau; chuẩn bị tài khoản song song

- [B] **Cấu hình nhà cung cấp:** Tạo Google OAuth web client và Meta App, tài khoản thử/quyền cần thiết; khai báo callback đúng URL đã triển khai và lưu credentials riêng trên hosting. Backend đã có strategy/state/callback; chưa có bằng chứng đăng nhập thật với nhà cung cấp.
- [ ] **Google / frontend:** Thêm nút khởi tạo OAuth, khôi phục user và CSRF sau redirect, trạng thái từ chối/lỗi; hoàn thiện giao diện TOTP và thống nhất yêu cầu 2FA giữa password login và OAuth trước khi bật công khai. FE chưa có luồng OAuth/TOTP. Backend hiện fail-closed với tài khoản bật 2FA (không cấp token trực tiếp), nhưng chưa có OAuth-specific TOTP challenge.
- [ ] **Facebook / liên kết tài khoản:** `mapFacebookProfile()` hiện luôn đặt `emailVerified: false`; do repository từ chối unverified identity, Facebook sign-in mới và liên kết tài khoản hiện chưa dùng được. Hoàn thiện UX/cơ chế chứng minh quyền sở hữu dựa trên bằng chứng Meta thực tế; không nới trust check. Nghiệm thu người dùng mới/cũ, email thiếu/chưa xác minh, state hết hạn/replay, cookie, refresh/logout và 2FA.

## P2 — Bằng chứng chất lượng, observability và xuất bản

- [B] **PayPal — chuẩn bị bên ngoài:** Tạo REST app sandbox và tài khoản người mua/người bán thử; lưu credentials riêng. Đăng ký webhook khi đã có endpoint HTTPS thực tế.
- [ ] **PayPal — triển khai sau các P0 checkout:** Hiện chỉ hỗ trợ COD, chưa có PayPal adapter/API. Thiết kế create/capture/refund và trạng thái thanh toán; xác thực chữ ký webhook, idempotency và đối chiếu order/amount/currency; kiểm thử hủy, lỗi/timeout, webhook trùng/đến muộn và không nhân đôi order/trừ stock. Đây là phần cần viết code, không chỉ chờ credentials; chưa tự wire Saga vào runtime khi chưa có bằng chứng end-to-end.
- [~] **[#149 — Release hygiene](https://github.com/Thang4869/TriAD-Backend/issues/149):** Đã rà SECURITY/CONTRIBUTING/LICENSE/.env.example/CHANGELOG, onboarding, MIT metadata và GitHub topics; Node 22.22+ khớp CI. Đã chạy `npm run release:dry-run -- origin/main` trên SHA `db237dc`: SemVer, package/lockfile, Git ref và tag collision checks PASS; dry-run exit 2 đúng vì CHANGELOG chưa có section `[1.0.0]` (chỉ có `[Unreleased]`). Không tạo/push tag. Chưa có local/remote tag hoặc GitHub Release; cần release notes versioned, commit được review và CI xanh trước khi maintainer sign-off.
- [~] **[#150 — Portfolio/demo](https://github.com/Thang4869/TriAD-Backend/issues/150):** Có frontend/backend staging HTTPS công khai; read-only smoke ngày 30/11 đạt 5/5 (health/live, readiness, catalog, metrics 404, Swagger 404). Đã tạo static OpenAPI 3.0.0 (36 API paths, localhost-only server), exporter và reviewer evidence guide liên kết CI/coverage/mutation/recovery/k6. Full login→cart→checkout được kiểm chứng trên isolated CI E2E, chưa chạy credentialed journey trên hosted staging; k6 là local-only, không đại diện production capacity/SLO.

## Các đầu việc ngang issue vẫn cần xác nhận

- [ ] **G0 / G1:** Rà README và sơ đồ với checkout COD transaction-based, Saga/payment chưa wire vào production; độc lập review claims, README onboarding trong 5 phút và release security metadata.
- [~] **G2 / G3:** Baseline hiện không có explicit `any`/`as any`/`as unknown as` trong `src`; Application không còn import Prisma types. Audit metadata, projection JSON, persisted Saga state, idempotency cache và OAuth callback được validate tại runtime bằng Zod/type guards. OrderItem/CartItem enforce positive safe-integer quantity cả khi hydrate; Cart quantity-change event mang previous/current quantity và update no-op không phát event. Money half-up rounding tests và pricing tests đã có sẵn. Đợt audit 30/11 bổ sung fail-closed 2FA cho Google/Facebook callback, pre-auth TOTP khi verify link cho tài khoản bật 2FA, và defensive copies cho Cart.items. Post-hardening unit: 161 files / 1.847 tests PASS; targeted 4 files / 139 tests PASS. Full suite trước hardening: 191 files / 2.049 tests PASS (30 integration files / 208 tests). Typecheck, lint, build và architecture sau hardening PASS (289 modules / 533 deps). G3 vẫn PARTIAL: runtime không khởi tạo Cart aggregate; cart mutations chưa chạy qua aggregate/outbox. Còn Facebook identity trust, OAuth/TOTP frontend, hydrator/domain invariants và event consumers.
- [ ] **G4 / G7:** Xác nhận migration với dữ liệu đại diện, outbox→projection trace/log correlation, Grafana dashboard, alert-to-runbook và SLO/burn logic trên môi trường chạy được.
- [ ] **G9:** Tạo INTERVIEW_QA/tài liệu tái lập từ bằng chứng thật; chỉ công bố số đo khi runbook/report và commit SHA đối chiếu được.

## Báo cáo rà soát lỗi còn tồn đọng

Chi tiết các phát hiện, root cause, mức độ ưu tiên, trạng thái sửa và giới hạn kiểm chứng được ghi tại [BACKEND-REMAINING-ISSUES.md](BACKEND-REMAINING-ISSUES.md). Các sửa đổi xác thực và Cart trong working tree chưa commit/deploy; GitHub CI trên base SHA không xác nhận các sửa đổi local. `npm audit` chưa có kết quả vì npm registry trả `ECONNRESET`; không được xem là audit sạch. Giữ G2/G3, #149 và #150 ở trạng thái PARTIAL/open.

## Điều kiện đóng mục

Chỉ giữ issue còn mở hoặc công việc chưa có acceptance evidence trong checklist. Khi issue đóng, không chép lại vào đây; lịch sử nằm tại issue/PR. Đóng từng mục khi **tất cả acceptance criteria** được kiểm chứng bằng commit SHA, PR, CI hiện hành và bằng chứng test/runbook có môi trường, ngày chạy, kết quả. Với bài chạy local, ghi rõ **local production-like PASS**, không gắn nhãn **deployed staging PASS**.

**Các lệnh kiểm tra code thường dùng:** `npm run typecheck`, `npm run lint`, `npm run architecture:check`, `npm test`, `npm run build` và các workflow CI đang áp dụng. Với các bài load/recovery phải đính kèm artifacts và thiết lập test.

**Nguồn:** [Issues](https://github.com/Thang4869/TriAD-Backend/issues) · [PRs](https://github.com/Thang4869/TriAD-Backend/pulls) · [Actions](https://github.com/Thang4869/TriAD-Backend/actions) · [Frontend](https://github.com/Thang4869/TriAD-12). Các runbook kỹ thuật/ADR vẫn để trong `docs/`, không sao chép tiến độ đã xong vào checklist.
