# Aether email setup

This setup uses Supabase Auth for both codes. For a low-volume demo, use a separate free Gmail account that supports [Google app passwords](https://support.google.com/accounts/answer/185833). Messages show that Gmail address. Gmail and Supabase have sending limits.

## 1. Connect the sender

Enable [2-Step Verification](https://myaccount.google.com/signinoptions/two-step-verification) for the sending Gmail account. On [App passwords](https://myaccount.google.com/apppasswords), create one named Aether IDP. If this page is unavailable, check Google's eligibility requirements. Never put your normal Gmail password in Supabase.

In [Supabase SMTP settings](https://supabase.com/dashboard/project/_/auth/smtp), enable custom SMTP.

| Field | Value |
| --- | --- |
| Sender email | Your full Gmail address |
| Sender name | Aether IDP |
| Host | smtp.gmail.com |
| Port | 587 (STARTTLS) |
| Username | The same full Gmail address |
| Password | The Google app password, without spaces |
| Minimum interval | 60 seconds |

Save the settings. No SMTP password belongs in Git, Render or the frontend.

## 2. Replace the two email templates

Open [Email templates](https://supabase.com/dashboard/project/_/auth/templates). Save a copy of each previous template first. Keep the braces and capital T exactly as shown. Each template should contain a code only, without a confirmation URL.

### Confirm signup

Subject — Verify your Aether IDP email

```html
<h2>Verify your Aether IDP email</h2>
<p>Enter this one-time code on the signup screen.</p>
<p style="font-size:28px;letter-spacing:4px;font-weight:bold">{{ .Token }}</p>
<p>Never share this code. If you didn't sign up, ignore this email.</p>
```

### Reset password

Subject — Reset your Aether IDP password

```html
<h2>Reset your Aether IDP password</h2>
<p>Enter this one-time code with your new password on the reset screen.</p>
<p style="font-size:28px;letter-spacing:4px;font-weight:bold">{{ .Token }}</p>
<p>Never share this code. If you didn't request a reset, ignore this email.</p>
```

## 3. Activate and test

Open [Sign In / Providers](https://supabase.com/dashboard/project/_/auth/providers). Keep Email and new signups enabled. Turn on **Confirm email** and save. This is the switch that makes Supabase require proof of email ownership. It applies to new signups across this project. Existing confirmed accounts can continue signing in.

Use a new email address you control at [Aether](https://aetheridp.onrender.com). Sign up and enter the code. Sign out and select **Forgot password?** to request a separate code. Enter it with a new password, then sign in. Do not send anyone your codes.

If mail does not arrive, check spam, the Supabase Auth logs and email rate limits. Check the SMTP sender and Gmail username match. [Supabase SMTP guide](https://supabase.com/docs/guides/auth/auth-smtp) · [Template variables](https://supabase.com/docs/guides/auth/auth-email-templates)
