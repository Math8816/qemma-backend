// ═══════════════════════════════════════════════════════════
//  src/utils/mailer.js
//  Resend-only email delivery.
//  • RESEND_API_KEY required in production.
//  • Console mode only outside production when no key is configured.
// ═══════════════════════════════════════════════════════════

const { Resend } = require('resend');

let resend = null;

function initResend() {
  if (resend) return resend;
  if (!process.env.RESEND_API_KEY) {
    return null;
  }
  resend = new Resend(process.env.RESEND_API_KEY);
  console.log('Resend initialized');
  return resend;
}

async function sendEmail({ to, subject, html, text }) {
  const client = initResend();

  if (!client) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('RESEND_API_KEY is not configured');
    }

    console.log('\n');
    console.log('EMAIL (Console Mode)');
    console.log('');
    console.log(`To: ${to}`);
    console.log(`Subject: ${subject}`);
    console.log(`Text: ${text || '(no text)'}`);
    console.log('\n');
    return { ok: true, dev: true, provider: 'console' };
  }

  const fromEmail = process.env.EMAIL_FROM || 'onboarding@resend.dev';
  const fromName = process.env.EMAIL_FROM_NAME || 'Stokzi';

  const { data, error } = await client.emails.send({
    from: `${fromName} <${fromEmail}>`,
    to: [to],
    subject,
    html: html || `<p>${text || ''}</p>`,
    text: text || '',
  });

  if (error) {
    console.error('Resend error:', error);
    throw new Error(error.message);
  }

  console.log(` Email sent to ${to} (Resend ID: ${data.id})`);
  return { ok: true, id: data.id, provider: 'resend' };
}

module.exports = { sendEmail, initResend };
