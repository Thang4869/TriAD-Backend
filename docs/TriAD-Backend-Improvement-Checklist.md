# TriAD Backend — Engineering Improvement Checklist

**Cập nhật:** 2026-12-06  
**Nguồn đối chiếu:** GitHub main, merged PRs, release v1.0.0 và tài liệu kỹ thuật hiện hành.  
**Mục đích:** Chỉ theo dõi việc chưa hoàn thành hoặc chưa có bằng chứng nghiệm thu. Issue/PR đã đóng không được giữ như công việc đang mở.

Trạng thái: **[ ]** chưa hoàn thành · **[~]** đang làm/thiếu nghiệm thu · **[B]** bị chặn bởi môi trường, tài khoản hoặc dữ liệu bên ngoài.

## 1. Ưu tiên kỹ thuật

### P1 — Domain model và authentication

- [ ] **G3 — Cart Aggregate runtime integration.** Cart aggregate hiện có invariant, defensive-copy getter và domain events, nhưng chưa được chứng minh là đường thực thi của cart application/runtime service. Quyết định rõ: tích hợp aggregate vào application service và persistence/outbox, hoặc thu hẹp phạm vi tuyên bố DDD. Bổ sung integration test qua service/API chứng minh invariant, persistence và event behavior.
- [ ] **Google OAuth + TOTP frontend flow.** Backend OAuth callback hiện fail-closed với tài khoản bật 2FA; chưa có OAuth-specific TOTP challenge UX hoàn chỉnh trên frontend. Thiết kế callback/recovery/pre-auth flow và kiểm thử end-to-end trước khi bật công khai.
- [ ] **Facebook OAuth identity trust.** Facebook profile mapper hiện không đánh dấu email là verified. Không hạ trust check để làm đăng nhập hoạt động. Xác minh bằng chứng ownership Meta cung cấp hoặc yêu cầu quy trình liên kết tài khoản riêng; giữ provider disabled cho đến khi có giải pháp an toàn.

### P2 — Reliability, quality và evidence

- [ ] **G4/G7 — Observability operations.** Bổ sung dashboard, actionable alerts, alert-to-runbook, SLO/burn-rate và trace/log correlation cho các luồng quan trọng. Hosted OTLP ingestion đã được nghiệm thu; điều đó không tự chứng minh SLO/alert coverage.
- [ ] **Dependency security audit.** Chạy lại npm audit trên môi trường truy cập được advisory service; phân loại và xử lý finding theo severity. Không ghi audit PASS nếu lệnh bị lỗi mạng hoặc còn finding chưa xử lý.
- [ ] **Repository-wide formatting.** Kiểm tra lại Prettier trên HEAD hiện tại. Audit cũ ghi 17 file không đạt; chỉ đóng khi lệnh hiện tại chạy sạch và kết quả được lưu.
- [ ] **G9 — Interview Q&A / engineering evidence.** Tạo tài liệu câu hỏi-phỏng vấn dựa trên kiến trúc và quyết định thực tế: trade-offs, failure modes, testing, security, observability, recovery. Mọi claim phải trỏ đến source, test, workflow hoặc runbook.
- [B] **Hosted credentialed journey.** Chạy login → cart → checkout trên staging HTTPS với tài khoản seeded an toàn, không dùng tài khoản cá nhân hoặc dữ liệu production. Ghi SHA, environment, run URL và artifact. Isolated CI E2E không thay thế hosted credentialed acceptance.
- [B] **Backup/restore operational continuity.** Duy trì xác minh backup định kỳ và restore drill có ghi thời gian; không tuyên bố PITR, Redis queue durability, RTO/RPO production nếu gói dịch vụ/môi trường chưa bảo đảm.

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
- OAuth 2FA callback guard, email-verification 2FA challenge handling và Cart.items defensive-copy hardening đã được commit trên main. Chi tiết implementation/tests ở BACKEND-REMAINING-ISSUES.md.
- Các Issue/PR đã đóng khác được truy xuất từ GitHub thay vì sao chép thành việc đang mở ở checklist.

## 3. Quy tắc nghiệm thu

- Chỉ đánh dấu hoàn thành khi có commit SHA đã merge, CI hiện hành và acceptance evidence đúng môi trường.
- Unit test không thay thế integration/API acceptance; isolated CI không thay thế hosted staging; hosted smoke không chứng minh full credentialed journey.
- Ghi rõ local, disposable CI, staging hay production. Không dùng từ “production-ready” nếu chưa có bằng chứng vận hành tương ứng.
- Không tạo Issue mới chỉ để tăng số lượng. Mở Issue khi có scope, owner, acceptance criteria và lý do theo dõi độc lập.

**Tài liệu liên quan:** [Remaining Issues & Audit Findings](BACKEND-REMAINING-ISSUES.md) · [Release procedure](RELEASING.md) · [Operations](OPERATIONS.md) · [Portfolio evidence](PORTFOLIO_EVIDENCE.md).
