import 'server-only';
import nodemailer from 'nodemailer';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeRecipients(value) {
  const recipients = Array.isArray(value) ? value : [value];
  if (recipients.length === 0 || recipients.some((email) => typeof email !== 'string' || !EMAIL_PATTERN.test(email.trim()))) {
    throw new Error('Provide at least one valid email recipient.');
  }
  return [...new Set(recipients.map((email) => email.trim()))];
}

function normalizeAttachments(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Email attachments must be an array.');

  return value.map((attachment) => {
    if (!attachment || typeof attachment.filename !== 'string' || !attachment.filename.trim()
      || attachment.filename.includes('/') || attachment.filename.includes('\\')
      || !(typeof attachment.content === 'string' || Buffer.isBuffer(attachment.content) || attachment.content instanceof Uint8Array)) {
      throw new Error('Each attachment must have a filename and in-memory content.');
    }

    return {
      filename: attachment.filename.trim(),
      content: attachment.content,
      ...(typeof attachment.contentType === 'string' ? { contentType: attachment.contentType } : {}),
    };
  });
}

function createTransporter() {
  const host = process.env.SMTP_HOST?.trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER?.trim();
  const password = process.env.SMTP_PASSWORD;
  const secure = process.env.SMTP_SECURE === undefined
    ? port === 465
    : process.env.SMTP_SECURE.toLowerCase() === 'true';

  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !password) {
    throw new Error('Configure SMTP_HOST, SMTP_PORT, SMTP_USER, and SMTP_PASSWORD before sending email.');
  }

  return nodemailer.createTransport({
    host,
    port,
    secure,
    requireTLS: !secure,
    auth: { user, pass: password },
  });
}

/**
 * Sends an email through the configured SMTP service.
 * Attachments must be passed as in-memory content; filesystem paths are not accepted.
 */
export async function sendMail({ to, cc, subject, text, html, attachments }) {
  const recipients = normalizeRecipients(to);
  const ccRecipients = cc ? normalizeRecipients(cc) : [];
  const normalizedSubject = typeof subject === 'string' ? subject.trim() : '';
  const fromEmail = process.env.SMTP_FROM_EMAIL?.trim();
  const fromName = process.env.SMTP_FROM_NAME?.trim() || 'Maintenance Module';

  if (!normalizedSubject || /[\r\n]/.test(normalizedSubject)) {
    throw new Error('Provide a valid email subject.');
  }
  if (typeof text !== 'string' && typeof html !== 'string') {
    throw new Error('Email text or HTML content is required.');
  }
  if (!fromEmail || !EMAIL_PATTERN.test(fromEmail)) {
    throw new Error('Configure a valid SMTP_FROM_EMAIL before sending email.');
  }

  const transporter = createTransporter();
  const result = await transporter.sendMail({
    from: { name: fromName, address: fromEmail },
    to: recipients,
    ...(ccRecipients.length ? { cc: ccRecipients } : {}),
    subject: normalizedSubject,
    ...(typeof text === 'string' ? { text } : {}),
    ...(typeof html === 'string' ? { html } : {}),
    attachments: normalizeAttachments(attachments),
  });

  if (result.accepted.length === 0) {
    throw new Error('The SMTP service did not accept the email for delivery.');
  }

  return {
    messageId: result.messageId,
    accepted: result.accepted,
    rejected: result.rejected,
  };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

/**
 * Sends the weekly maintenance summary, optionally attaching an in-memory workbook.
 */
export function sendWeeklyOverviewEmail({ to, weekStart, weekEnd, metrics, attachment }) {
  if (!weekStart || !weekEnd || !metrics || typeof metrics !== 'object') {
    throw new Error('Week dates and weekly overview metrics are required.');
  }

  const fields = [
    ['Active machines', metrics.activeMachines],
    ['Idle machines', metrics.idleMachines],
    ['Under maintenance', metrics.underMaintenance],
    ['PPM due this week', metrics.ppmDue],
    ['Open store indents', metrics.openIndents],
    ['Low-stock spare items', metrics.lowStockItems],
  ];
  if (fields.some(([, value]) => !Number.isFinite(value) || value < 0)) {
    throw new Error('All weekly overview metrics must be non-negative numbers.');
  }

  const subject = `Weekly Maintenance Overview — ${weekStart} to ${weekEnd}`;
  const text = [
    `Weekly Maintenance Overview — ${weekStart} to ${weekEnd}`,
    '',
    ...fields.map(([label, value]) => `${label}: ${value}`),
    '',
    'Please review the attached report and follow up on items requiring attention.',
  ].join('\n');
  const html = `
    <h2>Weekly Maintenance Overview</h2>
    <p>Reporting period: ${escapeHtml(weekStart)} to ${escapeHtml(weekEnd)}</p>
    <table style="border-collapse:collapse">
      ${fields.map(([label, value]) => `<tr><th style="padding:6px 12px;text-align:left">${escapeHtml(label)}</th><td style="padding:6px 12px">${value}</td></tr>`).join('')}
    </table>
    <p>Please review the attached report and follow up on items requiring attention.</p>
  `;

  return sendMail({
    to,
    subject,
    text,
    html,
    attachments: attachment ? [attachment] : [],
  });
}
