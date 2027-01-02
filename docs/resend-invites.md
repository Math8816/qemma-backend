# Resend Invitations — Production Setup

## Current code state

- SMTP was removed from `src/utils/mailer.js`.
- `nodemailer` was removed from `package.json`.
- Resend is the only email provider.
- `RESEND_API_KEY` is required in production.
- Development without a key prints the email to the console instead of sending.
- Invitation emails include the Stokzi logo, name, and tagline.

## Required Render variables

```env
RESEND_API_KEY=re_...
EMAIL_FROM=no-reply@stokzi.com
EMAIL_FROM_NAME=Stokzi
FRONTEND_URL=https://stokzi.com
```

If you verify `send.stokzi.com` in Resend instead of the root domain:

```env
EMAIL_FROM=no-reply@send.stokzi.com
```

Optional:

```env
EMAIL_LOGO_URL=https://stokzi.com/logo512.png
```

Remove obsolete SMTP variables from Render:

```text
SMTP_HOST
SMTP_PORT
SMTP_USER
SMTP_PASS
SMTP_FROM
```

## Resend setup

1. Create a Resend account.
2. Add `stokzi.com` (or the recommended `send.stokzi.com`).
3. Open the Resend DNS records for that domain.
4. Add the exact DKIM, SPF, MX, and verification records to Cloudflare DNS.
5. In Cloudflare, keep mail CNAME/TXT records on **DNS only** (not orange-cloud proxied).
6. Wait for Resend to show **Verified**.
7. Create an API key with **Sending access**, restricted to the verified domain.
8. Put the key in Render as `RESEND_API_KEY`.

Resend recommends using a subdomain such as `send.stokzi.com` for sending reputation isolation. If you use the root `stokzi.com`, the sender address must still be on the verified domain.

## End-to-end invitation test

1. Deploy the backend.
2. Open Render logs and confirm `Resend initialized`.
3. Create an invitation from the admin panel.
4. Check render logs for:
   - `Invitation sent to ...` and a Resend ID, or
   - `Failed to send email`.
5. Check the Resend dashboard email log.
6. In Gmail open **Show original** and verify:
   - SPF pass.
   - DKIM pass.
   - DMARC pass.
7. Test the invitation login link.
8. Test the resend-invitation action.

## Important behavior

If Resend fails, the invitation record is still created, but the email is not delivered. Check Render logs and Resend logs, then use the resend action.

Password reset uses the same Resend-only mailer automatically.

## Common failures

- `RESEND_API_KEY is not configured`: add the key to Render and redeploy.
- 403 from Resend: API key lacks Sending access or is restricted to a different domain.
- Email rejected: `EMAIL_FROM` is not on the verified Resend domain.
- Verification pending: DNS is missing, duplicated, or CNAME is proxied.
- Gmail spam: DMARC missing or sending volume just started; warm up gradually.
