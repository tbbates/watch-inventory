import nodemailer from 'nodemailer';
import { HttpError } from './http.ts';

export type Mail = { to: string; subject: string; text: string; html: string; from?: string };
export type Send = (mail: Mail) => Promise<void>;

// SMTP from env (Proton: smtp.protonmail.ch, 587, an SMTP token as the password).
// Without SMTP_USER it sends unauthenticated, for a local catcher like Mailpit.
export function smtpSender(): Send {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM } = process.env;
  if (!SMTP_HOST || !MAIL_FROM || (SMTP_USER && !SMTP_PASS)) throw new HttpError(503, 'Email is not configured.');
  const port = Number(SMTP_PORT || 587);
  const transport = nodemailer.createTransport({
    host: SMTP_HOST, port, secure: port === 465, requireTLS: !!SMTP_USER && port !== 465,
    auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
  });
  return async (mail) => { await transport.sendMail({ from: MAIL_FROM, ...mail }); };
}
