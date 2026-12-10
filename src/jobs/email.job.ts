import nodemailer from "nodemailer";
import { logger } from "@core/logger/winston";

interface EmailJobData {
  to: string;
  subject: string;
  template?: string;
  data?: Record<string, unknown>;
}

const smtpPort = Number(process.env.SMTP_PORT) || 587;

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || "smtp.gmail.com",
  port: smtpPort,
  secure: smtpPort === 465,
  dnsTimeout: 10_000,
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 30_000,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

const escapeHtml = (value: unknown): string =>
  String(value ?? "").replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });

export const processEmail = async (job: { data: EmailJobData }) => {
  const { to, subject, template, data } = job.data;
  logger.info(`Sending email to ${to} with subject "${subject}"`);

  const name = escapeHtml(data?.name);
  const safeSubject = escapeHtml(subject);
  let verifyUrl = "";
  if (template === "verify-email") {
    if (typeof data?.verifyUrl !== "string") {
      throw new Error("Verification URL must be an absolute HTTP(S) URL");
    }
    let parsed: URL;
    try {
      parsed = new URL(data.verifyUrl);
    } catch {
      throw new Error("Verification URL must be an absolute HTTP(S) URL");
    }
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error("Verification URL must be an absolute HTTP(S) URL");
    }
    verifyUrl = escapeHtml(data.verifyUrl);
  }

  let html = `<h1>${safeSubject}</h1><p>Hello ${name}</p>`;
  if (template === "welcome") {
    html = `<h1>Welcome to TriAD!</h1><p>Hi ${name}, thanks for joining!</p>`;
  } else if (template === "order-confirmation") {
    html = `<h1>Order Confirmation</h1><p>Your order #${escapeHtml(data?.orderNumber)} is confirmed. Total: ${escapeHtml(data?.total)}</p>`;
  } else if (template === "verify-email") {
    html = `
      <h1>Verify your TriAD account</h1>
      <p>Hi ${name},</p>
      <p>Please confirm your email address by clicking the link below. This link expires in 15 minutes.</p>
      <p><a href="${verifyUrl}" target="_blank">Verify my email</a></p>
      <p>If the button doesn't work, copy and paste this URL into your browser:</p>
      <p>${verifyUrl}</p>
    `;
  } else if (template === "password-reset-code") {
    const code = escapeHtml(data?.code);
    html = `
      <h1>Mã xác minh đặt lại mật khẩu TriAD</h1>
      <p>Xin chào ${name},</p>
      <p>Mã xác minh của bạn là:</p>
      <p style="font-size:28px;font-weight:700;letter-spacing:8px">${code}</p>
      <p>Mã có hiệu lực trong 10 phút và chỉ sử dụng được một lần.</p>
      <p>Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này.</p>
    `;
  } else if (template === "support-ticket-created") {
    const ticketNumber = escapeHtml(data?.ticketNumber);
    html = `
      <h1>TriAD đã tiếp nhận yêu cầu hỗ trợ</h1>
      <p>Xin chào ${name},</p>
      <p>Yêu cầu hỗ trợ của bạn đã được tạo thành công.</p>
      <p><strong>Mã phiếu:</strong> ${ticketNumber}</p>
      <p>Hãy dùng mã phiếu cùng mã truy cập bí mật được hiển thị một lần trên trang tạo phiếu để tra cứu tiến độ.</p>
      <p>Vì lý do bảo mật, email này không chứa mã truy cập bí mật.</p>
    `;
  } else if (template === "support-ticket-reply") {
    const ticketNumber = escapeHtml(data?.ticketNumber);
    const ticketSubject = escapeHtml(data?.ticketSubject);
    const replyBody = escapeHtml(data?.replyBody).replace(/\r?\n/g, "<br>");
    html = `
      <h1>TriAD đã phản hồi yêu cầu hỗ trợ</h1>
      <p>Xin chào ${name},</p>
      <p>Đội ngũ hỗ trợ đã phản hồi phiếu <strong>${ticketNumber}</strong>.</p>
      <p><strong>Yêu cầu:</strong> ${ticketSubject}</p>
      <div style="margin:20px 0;padding:16px;border:1px solid #e2e8f0;border-radius:12px;white-space:normal">${replyBody}</div>
      <p>Bạn có thể đăng nhập hoặc sử dụng trang Support để tiếp tục trao đổi về yêu cầu này.</p>
    `;
  }

  await transporter.sendMail({
    from: `"TriAD" <${process.env.SMTP_FROM || "noreply@triad.com"}>`,
    to,
    subject,
    html,
  });

  return { success: true };
};
