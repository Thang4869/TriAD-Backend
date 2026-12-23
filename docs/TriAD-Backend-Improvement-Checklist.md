# TriAD Backend — Engineering Improvement Checklist

**Cập nhật:** 2026-12-24

**Nguồn đối chiếu:** GitHub `main` tại `933ad8b488ce7f64bcf2f2828baaa190b5c72654`, merged PRs và trạng thái Issues được kiểm tra ngày 2026-12-24.  
**Mục đích:** Chỉ theo dõi việc chưa hoàn thành hoặc chưa có bằng chứng nghiệm thu. Issue/PR đã đóng không được giữ như công việc đang mở.

Trạng thái: **[ ]** chưa hoàn thành · **[~]** đang làm/thiếu nghiệm thu · **[B]** bị chặn bởi môi trường, tài khoản hoặc dữ liệu bên ngoài.

## 1. Ưu tiên kỹ thuật

### P1 — Domain model và authentication

- [~] **Google OAuth + TOTP frontend flow.** Backend handoff và TOTP challenge đã được triển khai qua PR #331, #334, #339 và #345; luồng mới dùng one-time exchange code opaque, lưu digest SHA-256 và vẫn yêu cầu TOTP trước khi cấp session. Còn cần hosted staging acceptance với tài khoản thử nghiệm đã bật 2FA.
- [~] **Facebook OAuth identity trust.** PR #331 và #336 đã ngăn implicit account linking và giữ provider tắt mặc định bằng `FACEBOOK_OAUTH_ENABLED=false`. Email chưa được tin cậy không được tự động liên kết; vẫn cần cấu hình provider và hosted acceptance trước khi bật.

### P2 — Reliability, quality và evidence

- [~] **G4/G7 — Observability operations.** Đã sửa request ID được tạo sau logger và bổ sung requestId/traceId correlation trong log; runbook SLI/alert được ghi tại [OBSERVABILITY_OPERATIONS.md](OBSERVABILITY_OPERATIONS.md). Production scrape endpoint đã được bảo vệ bằng Bearer token; Grafana scrape/ingestion, dashboard, alert delivery và SLO measurement vẫn pending. OTLP trace ingestion không tự chứng minh metric/alert coverage.
- [ ] **Dependency security audit.** Chạy lại npm audit trên môi trường truy cập được advisory service; phân loại và xử lý finding theo severity. Không ghi audit PASS nếu lệnh bị lỗi mạng hoặc còn finding chưa xử lý.
- [ ] **Repository-wide formatting.** Kiểm tra lại Prettier trên HEAD hiện tại. Audit cũ ghi 17 file không đạt; chỉ đóng khi lệnh hiện tại chạy sạch và kết quả được lưu.
- [x] **G9 — Interview Q&A / engineering evidence.** Issue [#364](https://github.com/Thang4869/TriAD-Backend/issues/364) đã đóng completed ngày 2026-12-20. Duy trì liên kết mọi claim tới source, test, workflow hoặc runbook.
- [B] **Hosted credentialed journey.** Chạy login → cart → checkout trên staging HTTPS với tài khoản seeded an toàn, không dùng tài khoản cá nhân hoặc dữ liệu production. Ghi SHA, environment, run URL và artifact. Isolated CI E2E không thay thế hosted credentialed acceptance.
- [B] **Backup/restore operational continuity.** Duy trì xác minh backup định kỳ và restore drill có ghi thời gian; không tuyên bố PITR, Redis queue durability, RTO/RPO production nếu gói dịch vụ/môi trường chưa bảo đảm.

### P1/P2 — Hosted acceptance còn mở

- [B] [#358 — Hosted login → cart → COD checkout](https://github.com/Thang4869/TriAD-Backend/issues/358): cần tài khoản staging thử nghiệm và bằng chứng journey đầy đủ.
- [B] [#359 — Outbox relay recovery với Redis/BullMQ thật](https://github.com/Thang4869/TriAD-Backend/issues/359): cần staging queue/worker recovery drill.
- [B] [#360 — Verification email và SMTP recovery](https://github.com/Thang4869/TriAD-Backend/issues/360): cần mailbox thử nghiệm được kiểm soát.
- [B] [#363 — Grafana metrics ingestion/dashboard](https://github.com/Thang4869/TriAD-Backend/issues/363): cần xác minh scrape, datasource, dashboard và alert.
- [x] [#361 — Durable verification-email resend](https://github.com/Thang4869/TriAD-Backend/issues/361): merged [PR #368](https://github.com/Thang4869/TriAD-Backend/pull/368), CI passed on merge commit `933ad8b488ce7f64bcf2f2828baaa190b5c72654`.
- [x] [#362 — Invalidate older verification links](https://github.com/Thang4869/TriAD-Backend/issues/362): closed completed 2026-12-23.

### P3 — Feature expansion, không phải release blocker hiện tại

- [ ] **PayPal sandbox/payment workflow.** Hiện checkout runtime là COD transaction-based; chưa có PayPal adapter. Chỉ triển khai khi cần mở rộng thanh toán: create/capture/refund, signed webhook verification, idempotent reconciliation, durable recovery/compensation và end-to-end tests. Không mô tả Saga/payment interface hoặc unit tests là payment workflow đã chạy production.
- [B] **Provider credentials and accounts.** Google/Meta/PayPal credentials, provider permissions và tài khoản sandbox cần người quản trị cung cấp; không tự tạo hoặc giả định đã cấu hình.

## 2. Đã hoàn thành — không làm lại

- Release **v1.0.0** đã được tạo và công bố: https://github.com/Thang4869/TriAD-Backend/releases/tag/v1.0.0.
- Issue #141: hosted OTLP trace ingestion/visibility đã được nghiệm thu theo scope đã ghi trong OTEL_STAGING_ACCEPTANCE.md.
- Issue #143: backup/cutover/restore acceptance cho demo đã hoàn thành theo scope và giới hạn trong OPERATIONS.md; không đồng nghĩa có PITR/RTO/RPO production.
- Issue #147: admin audit trail đã đóng.
- Issue #149: release hygiene đã đóng; release v1.0.0 hiện tồn tại.
- Issue #150: portfolio/evidence documentation đã được cập nhật qua PR #322; vẫn phân biệt static/read-only demo, isolated CI và hosted credentialed journey.
- **G3 — Cart Aggregate runtime integration: completed.** Cart application/repository hydrates and mutates the aggregate inside the database transaction; domain events are persisted through Outbox. Integration coverage is in `tests/integration/cart.repository.test.ts`. PR #327 completed the runtime integration; PR #330 added inactive-product mutation protection.
- OAuth 2FA callback guard, email-verification 2FA challenge handling và Cart.items defensive-copy hardening đã được commit trên main. Chi tiết implementation/tests ở BACKEND-REMAINING-ISSUES.md.
- Các Issue/PR đã đóng khác được truy xuất từ GitHub thay vì sao chép thành việc đang mở ở checklist.

## 3. Quy tắc nghiệm thu

- Chỉ đánh dấu hoàn thành khi có commit SHA đã merge, CI hiện hành và acceptance evidence đúng môi trường.
- Unit test không thay thế integration/API acceptance; isolated CI không thay thế hosted staging; hosted smoke không chứng minh full credentialed journey.
- Ghi rõ local, disposable CI, staging hay production. Không dùng từ “production-ready” nếu chưa có bằng chứng vận hành tương ứng.
- Không tạo Issue mới chỉ để tăng số lượng. Mở Issue khi có scope, owner, acceptance criteria và lý do theo dõi độc lập.

**Tài liệu liên quan:** [Remaining Issues & Audit Findings](BACKEND-REMAINING-ISSUES.md) · [Release procedure](RELEASING.md) · [Operations](OPERATIONS.md) · [Portfolio evidence](PORTFOLIO_EVIDENCE.md).
