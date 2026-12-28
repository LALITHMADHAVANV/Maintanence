import 'server-only';

import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import type { TenantDb } from '@/lib/mongodb';
import { sendMail } from '@/lib/services/mailService';
import { sendCompanyPushNotification } from '@/lib/services/pushNotificationService';
import type { PPMSchedule, RepairTicket, UserRole } from '@/types/cmms';

export interface EscalationReportOptions {
  to: string | string[];
  cc?: string | string[];
  force?: boolean;
  actorId?: string;
}

export interface DelayedBreakdownItem {
  id: string;
  machineId: string;
  location: string;
  issue: string;
  status: string;
  assignedTo: string;
  reportedAt: string;
  delayReason: string;
  ageLabel: string;
}

export interface OverduePpmItem {
  id: string;
  machineId: string;
  task: string;
  frequency: string;
  nextDue: string;
  assignedTo: string;
  status: string;
  daysOverdue: number;
}

export interface EscalationReportData {
  companyName: string;
  companySlug: string;
  reportDate: string;
  delayedBreakdowns: DelayedBreakdownItem[];
  overduePpms: OverduePpmItem[];
}

const IST_TZ = 'Asia/Kolkata';

function toIstDay(input: Date | string | number): string {
  const d = new Date(input);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString('en-CA', { timeZone: IST_TZ }) : '';
}

function fmtDateTimeIst(input?: string | Date | null): string {
  if (!input) return '-';
  const d = new Date(input);
  if (!Number.isFinite(d.getTime())) return String(input);
  return d.toLocaleString('en-IN', {
    timeZone: IST_TZ,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function formatAge(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes < 1) return '< 1m';
  if (minutes < 60) return `${Math.floor(minutes)}m`;
  const hrs = Math.floor(minutes / 60);
  const mins = Math.floor(minutes % 60);
  if (hrs < 24) return mins ? `${hrs}h ${mins}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch] || ch);
}

export async function gatherEscalationData(db: TenantDb): Promise<EscalationReportData> {
  const now = Date.now();
  const reportDate = toIstDay(now);
  const todayStartMs = new Date(`${reportDate}T00:00:00+05:30`).getTime();

  const [repairs, ppms] = await Promise.all([
    db.collection<RepairTicket>('repair_tickets').find({}).toArray(),
    db.collection<PPMSchedule>('ppm_schedules').find({}).toArray(),
  ]);

  const delayedBreakdowns: DelayedBreakdownItem[] = [];
  for (const ticket of repairs) {
    const status = String(ticket.status || '').toUpperCase();
    if (status === 'COMPLETED' || status === 'REJECTED') continue;

    const reportedMs = ticket.reportedAt ? new Date(ticket.reportedAt).getTime() : NaN;
    const ageMinutes = Number.isFinite(reportedMs) ? Math.max(0, (now - reportedMs) / 60_000) : 0;
    const assignee = (ticket.attendedBy || '').trim();
    const isUnassigned = !assignee || assignee.toLowerCase() === 'unassigned';
    const dueMs = ticket.repairDueDate ? new Date(ticket.repairDueDate).getTime() : NaN;
    const dueDay = ticket.repairDueDate ? toIstDay(ticket.repairDueDate) : '';
    const isPastDue = Boolean(
      dueDay && (ticket.repairDueDate?.includes('T') ? Number.isFinite(dueMs) && dueMs < now : dueDay < reportDate)
    );

    let delayReason = '';
    if (isPastDue) delayReason = `Past due (${dueDay})`;
    else if (isUnassigned && ageMinutes >= 5) delayReason = 'Unattended > 5 min';
    else if (ageMinutes >= 240) delayReason = 'Open > 4 hours';
    else delayReason = 'Pending work';

    delayedBreakdowns.push({
      id: String(ticket.id || '-'),
      machineId: String(ticket.machineId || '-'),
      location: [ticket.unit, ticket.line].filter(Boolean).join(' / ') || '-',
      issue: `${ticket.faultCategory || 'Breakdown'}: ${ticket.faultDetails || '-'}`,
      status: status || 'OPEN',
      assignedTo: isUnassigned ? 'Unassigned' : assignee,
      reportedAt: fmtDateTimeIst(ticket.reportedAt),
      delayReason,
      ageLabel: formatAge(ageMinutes),
    });
  }

  const overduePpms: OverduePpmItem[] = [];
  for (const task of ppms) {
    const status = String(task.status || '').toUpperCase();
    if (status === 'COMPLETED') continue;
    const dueDay = task.nextDue ? (/^\d{4}-\d{2}-\d{2}$/.test(String(task.nextDue)) ? String(task.nextDue) : toIstDay(task.nextDue)) : '';
    const isOverdue = status === 'OVERDUE' || Boolean(dueDay && dueDay < reportDate);
    if (!isOverdue) continue;

    const dueMs = dueDay ? new Date(`${dueDay}T00:00:00+05:30`).getTime() : todayStartMs;
    const daysOverdue = Math.max(0, Math.floor((todayStartMs - dueMs) / 86_400_000));

    overduePpms.push({
      id: String(task.id || '-'),
      machineId: String(task.machineId || '-'),
      task: String(task.task || 'Scheduled PPM'),
      frequency: String(task.frequency || '-'),
      nextDue: dueDay || '-',
      assignedTo: (task.assignedTo || '').trim() || 'Unassigned',
      status: isOverdue ? 'OVERDUE' : status,
      daysOverdue,
    });
  }

  return {
    companyName: db.companyName,
    companySlug: db.tenant,
    reportDate,
    delayedBreakdowns,
    overduePpms,
  };
}

export function buildEscalationPdf(data: EscalationReportData): Buffer {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;

  // Alert Header
  doc.setFillColor(127, 29, 29);
  doc.rect(0, 0, pageWidth, 84, 'F');
  doc.setTextColor(254, 202, 202);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text('MAINTENANCE MODULE  |  ESCALATION REPORT', margin, 28);
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.text(`${data.companyName} — Delayed & Pending Works`, margin, 52);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(254, 226, 226);
  doc.setFontSize(10);
  doc.text(`Date: ${data.reportDate} (IST)  |  Pending Breakdowns: ${data.delayedBreakdowns.length}  |  Overdue PPMs: ${data.overduePpms.length}`, margin, 70);

  let y = 110;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.setTextColor(15, 23, 42);
  doc.text('1. Delayed & Pending Breakdowns', margin, y);

  autoTable(doc, {
    startY: y + 8,
    head: [['Ticket ID', 'Machine', 'Unit / Line', 'Issue', 'Status', 'Assigned', 'Reported', 'Age', 'Delay Reason']],
    body: data.delayedBreakdowns.length
      ? data.delayedBreakdowns.map((b) => [b.id, b.machineId, b.location, b.issue, b.status, b.assignedTo, b.reportedAt, b.ageLabel, b.delayReason])
      : [['-', '-', '-', 'No delayed or pending breakdown tickets.', '-', '-', '-', '-', '-']],
    theme: 'grid',
    headStyles: { fillColor: [185, 28, 28], textColor: 255, fontSize: 7.5 },
    bodyStyles: { fontSize: 7.5, textColor: [30, 41, 59] },
    margin: { left: margin, right: margin },
  });

  const afterBreakdowns = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable;
  y = (afterBreakdowns?.finalY ?? 180) + 26;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.setTextColor(15, 23, 42);
  doc.text('2. Overdue & Delayed PPM Schedules', margin, y);

  autoTable(doc, {
    startY: y + 8,
    head: [['PPM ID', 'Machine', 'Task', 'Frequency', 'Due Date', 'Assigned', 'Days Overdue', 'Status']],
    body: data.overduePpms.length
      ? data.overduePpms.map((p) => [p.id, p.machineId, p.task, p.frequency, p.nextDue, p.assignedTo, String(p.daysOverdue), p.status])
      : [['-', '-', 'No overdue or delayed PPM schedules.', '-', '-', '-', '-', '-']],
    theme: 'grid',
    headStyles: { fillColor: [180, 83, 9], textColor: 255, fontSize: 7.5 },
    bodyStyles: { fontSize: 7.5, textColor: [30, 41, 59] },
    margin: { left: margin, right: margin },
  });

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(`${data.companyName} — Escalation Report (${data.reportDate}, IST)`, margin, pageHeight - 24);
    doc.text(`Page ${i} of ${pages}`, pageWidth - margin - 48, pageHeight - 24);
  }

  return Buffer.from(doc.output('arraybuffer'));
}

const ESCALATION_ROLES: UserRole[] = [
  'ADMIN',
  'ASSET_MANAGER',
  'CEO',
  'HEAD_MECHANIC_MANAGER',
  'SENIOR_MECHANIC',
  'SENIOR_ELECTRICIAN',
];

export async function sendEscalationReport(
  db: TenantDb,
  options: EscalationReportOptions
) {
  const data = await gatherEscalationData(db);
  const totalItems = data.delayedBreakdowns.length + data.overduePpms.length;

  if (totalItems === 0 && !options.force) {
    return {
      sent: false,
      skipped: true,
      reason: 'No delayed/pending breakdowns or overdue PPM schedules.',
      counts: {
        delayedBreakdowns: 0,
        overduePpms: 0,
      },
    };
  }

  const pdfBuffer = buildEscalationPdf(data);
  const filename = `${data.companySlug}-escalation-report-${data.reportDate}.pdf`;
  const subject = `${data.companyName} — Escalation Report: Delayed / Pending Works (${data.reportDate})`;

  const html = `
    <div style="font-family:Segoe UI,Arial,sans-serif;max-width:660px;margin:0 auto;padding:24px;background:#fef2f2;color:#0f172a">
      <div style="background:#7f1d1d;color:#fff;padding:18px 22px;border-radius:12px">
        <div style="font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#fecaca">Maintenance Module • Escalation Report</div>
        <h2 style="margin:6px 0 4px;font-size:19px">${escapeHtml(data.companyName)} — Delayed &amp; Pending Works</h2>
        <div style="font-size:12px;color:#fee2e2">Date: ${escapeHtml(data.reportDate)} (IST)</div>
      </div>
      <table style="width:100%;border-collapse:collapse;margin-top:16px;background:#fff;border:1px solid #fecaca;font-size:13px">
        <thead>
          <tr style="background:#991b1b;color:#fff">
            <th style="padding:9px 12px;text-align:left">Escalation Category</th>
            <th style="padding:9px 12px;text-align:right">Count</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="padding:8px 12px;border-bottom:1px solid #fee2e2">Delayed / Pending Breakdown Tickets</td>
            <td style="padding:8px 12px;border-bottom:1px solid #fee2e2;text-align:right;font-weight:700;color:#b91c1c">${data.delayedBreakdowns.length}</td>
          </tr>
          <tr>
            <td style="padding:8px 12px">Overdue / Delayed PPM Schedules</td>
            <td style="padding:8px 12px;text-align:right;font-weight:700;color:#b45309">${data.overduePpms.length}</td>
          </tr>
        </tbody>
      </table>
      <p style="margin-top:14px;font-size:13px;color:#334155">Attached PDF: <strong>${escapeHtml(filename)}</strong> — full tabular details of delayed/pending breakdowns and overdue PPM schedules.</p>
    </div>
  `;

  const mail = await sendMail({
    to: options.to,
    cc: options.cc,
    subject,
    text: `${data.companyName} Escalation Report (${data.reportDate}, IST)\nDelayed/Pending Breakdowns: ${data.delayedBreakdowns.length}\nOverdue PPM Schedules: ${data.overduePpms.length}\nAttached: ${filename}`,
    html,
    attachments: [{ filename, content: pdfBuffer, contentType: 'application/pdf' }],
  });

  let pushDispatched = false;
  try {
    await sendCompanyPushNotification(
      db,
      { roles: ESCALATION_ROLES, excludeUserId: options.actorId },
      {
        title: `Escalation: ${data.companyName} pending works`,
        body: `${data.delayedBreakdowns.length} delayed/pending breakdown(s) and ${data.overduePpms.length} overdue PPM schedule(s).`,
        data: {
          type: 'ESCALATION_REPORT',
          date: data.reportDate,
          url: `/${data.companySlug}/dashboard/messages`,
        },
      }
    );
    pushDispatched = true;
  } catch (err) {
    console.warn('Escalation push notification failed:', err);
  }

  return {
    sent: true,
    skipped: false,
    mail,
    attachment: filename,
    attachmentBytes: pdfBuffer.length,
    pushDispatched,
    counts: {
      delayedBreakdowns: data.delayedBreakdowns.length,
      overduePpms: data.overduePpms.length,
    },
  };
}
