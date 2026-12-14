// ═══════════════════════════════════════════════════════════
//  src/utils/mailer.js
//  إرسال البريد — SMTP أولًا (إن وُجد SMTP_HOST) ثم Resend
//  • SMTP: Gmail/أي مزوّد (مؤقت حتى توثيق نطاق)
//  • Resend: احتياطي/الإنتاج
//  • بلا أي إعداد: Console Mode (تطوير)
// ═══════════════════════════════════════════════════════════

const { Resend } = require('resend');

let resend = null;
let smtpTransport = null;

// ─── SMTP (Gmail مؤقتًا) ───
function initSmtp() {
  if (smtpTransport) return smtpTransport;
  if (!process.env.SMTP_HOST) return null;

  let nodemailer;
  try {
    nodemailer = require('nodemailer');
  } catch {
    console.warn('⚠️ nodemailer not installed. SMTP disabled — run: npm install nodemailer');
    return null;
  }

  const port = Number(process.env.SMTP_PORT || 587);
  smtpTransport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  console.log('✅ SMTP initialized');
  return smtpTransport;
}

// ─── Resend ───
function initResend() {
  if (resend) return resend;
  if (!process.env.RESEND_API_KEY) {
    console.warn('⚠️ RESEND_API_KEY not set. Email disabled.');
    return null;
  }
  resend = new Resend(process.env.RESEND_API_KEY);
  console.log('✅ Resend initialized');
  return resend;
}

// ─── Send Email ───
async function sendEmail({ to, subject, html, text }) {
  // 1) SMTP إن مُهيّأ
  const smtp = initSmtp();
  if (smtp) {
    try {
      const fromEmail = process.env.SMTP_FROM || process.env.SMTP_USER;
      const fromName = process.env.EMAIL_FROM_NAME || 'Qemma';

      const info = await smtp.sendMail({
        from: `${fromName} <${fromEmail}>`,
        to,
        subject,
        html: html || `<p>${text || ''}</p>`,
        text: text || '',
      });

      console.log(`✅ Email sent via SMTP to ${to} (ID: ${info.messageId})`);
      return { ok: true, id: info.messageId, provider: 'smtp' };
    } catch (err) {
      console.error('❌ SMTP send error:', err.message);
      throw err;
    }
  }

  // 2) Resend
  const client = initResend();

  // 3) Console Mode (تطوير بلا مزوّد)
  if (!client) {
    console.log('\n════════════════════════════════════');
    console.log('📧 EMAIL (Console Mode)');
    console.log('════════════════════════════════════');
    console.log(`To: ${to}`);
    console.log(`Subject: ${subject}`);
    console.log(`Text: ${text || '(no text)'}`);
    console.log('════════════════════════════════════\n');
    return { ok: true, dev: true };
  }

  try {
    const fromEmail = process.env.EMAIL_FROM || 'onboarding@resend.dev';
    const fromName = process.env.EMAIL_FROM_NAME || 'Qemma';

    const { data, error } = await client.emails.send({
      from: `${fromName} <${fromEmail}>`,
      to: [to],
      subject,
      html: html || `<p>${text || ''}</p>`,
      text: text || '',
    });

    if (error) {
      console.error('❌ Resend error:', error);
      throw new Error(error.message);
    }

    console.log(`✅ Email sent to ${to} (ID: ${data.id})`);
    return { ok: true, id: data.id, provider: 'resend' };
  } catch (err) {
    console.error('❌ Email send error:', err.message);
    throw err;
  }
}

module.exports = { sendEmail, initResend, initSmtp };
