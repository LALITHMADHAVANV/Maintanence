import 'server-only';

import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import type { TenantDb } from '@/lib/mongodb';
import { sendMail } from '@/lib/services/mailService';
import { sendCompanyPushNotification } from '@/lib/services/pushNotificationService';
import type { AssetLogEntry, Machine, PPMSchedule, RepairTicket, UnitRelocationRequest, UserRole } from '@/types/cmms';

export interface WeeklyEscalationOptions {
  to: string | string[];
  cc?: string | string[];
  weekStart?: string; // YYYY-MM-DD (IST)
  weekEnd?: string;   // YYYY-MM-DD (IST)
  actorId?: string;
}

export interface WeeklyEscalationMetrics {
  companyName: string;
  companySlug: string;
  weekStart: string;
  weekEnd: string;
  nextWeekEnd: string;
  totalMachines: number;
  activeMachines: number;
  idleMachines: number;
  upcomingPpmCount: number;
  overduePpmCount: number;
  pendingRelocationsCount: number;
  approvedRelocationsWeekCount: number;
  serviceStationInwardCount: number;
  weeklyBreakdownLogs: AssetLogEntry[];
  weeklyBreakdownTickets: RepairTicket[];
}

const IST_TZ = 'Asia/Kolkata';

function toIstDay(input: Date | string | number): string {
  const d = new Date(input);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleDateString('en-CA', { timeZone: IST_TZ });
}

function fmtDateTimeIst(input?: string | Date | null): string {
  if (!input) return 'Not recorded';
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

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch] || ch);
}

function resolveWeekWindow(options?: { weekStart?: string; weekEnd?: string }) {
  const now = new Date();
  const todayStr = toIstDay(now);
  const weekEnd = options?.weekEnd && /^\d{4}-\d{2}-\d{2}$/.test(options.weekEnd)
    ? options.weekEnd
    : todayStr;
  const weekStart = options?.weekStart && /^\d{4}-\d{2}-\d{2}$/.test(options.weekStart)
    ? options.weekStart
    : toIstDay(new Date(`${weekEnd}T00:00:00+05:30`).getTime() - 6 * 86_400_000);
  const nextWeekEnd = toIstDay(new Date(`${weekEnd}T00:00:00+05:30`).getTime() + 7 * 86_400_000);
  return { weekStart, weekEnd, nextWeekEnd };
}

function inDayRange(value: string | Date | undefined | null, startDay: string, endDay: string): boolean {
  if (!value) return false;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? String(value) : toIstDay(value);
  return Boolean(day && day >= startDay && day <= endDay);
}

export async function gatherWeeklyEscalationMetrics(
  db: TenantDb,
  window?: { weekStart?: string; weekEnd?: string }
): Promise<WeeklyEscalationMetrics> {
  const { weekStart, weekEnd, nextWeekEnd } = resolveWeekWindow(window);

  const [machines, repairs, ppms, relocations, assetLogs] = await Promise.all([
    db.collection<Machine>('machines').find({}).toArray(),
    db.collection<RepairTicket>('repair_tickets').find({}).toArray(),
    db.collection<PPMSchedule>('ppm_schedules').find({}).toArray(),
    db.collection<UnitRelocationRequest>('unit_relocation_requests').find({}).toArray(),
    db.collection<AssetLogEntry>('asset_logs').find({}).sort({ changedAt: -1 }).toArray(),
  ]);

  const activeMachines = machines.filter((m) => String(m.status || '').toUpperCase() === 'ACTIVE').length;
  const idleMachines = machines.filter((m) => String(m.status || '').toUpperCase() === 'IDLE').length;

  const openPpms = ppms.filter((p) => String(p.status || '').toUpperCase() !== 'COMPLETED');
  const upcomingPpmCount = openPpms.filter((p) => inDayRange(p.nextDue, weekEnd, nextWeekEnd)).length;
  const overduePpmCount = openPpms.filter((p) => {
    if (String(p.status || '').toUpperCase() === 'OVERDUE') return true;
    const due = p.nextDue ? String(p.nextDue).slice(0, 10) : '';
    return Boolean(due && due < weekEnd);
  }).length;

  const pendingRelocationsCount = relocations.filter((r) => String(r.status || '').toUpperCase() === 'PENDING').length;
  const approvedRelocationsWeekCount = relocations.filter(
    (r) => String(r.status || '').toUpperCase() === 'APPROVED' && inDayRange(r.reviewedAt || r.requestedAt, weekStart, weekEnd)
  ).length;

  const serviceStationInwardCount = machines.filter((m) => {
    if (m.status === 'SCRAP' || m.category === 'FURNITURE' || m.category === 'VEHICLE') return false;
    const loc = `${m.currentLine || ''} ${m.stationNo || ''} ${m.area || ''}`.toLowerCase();
    return loc.includes('service station') || (loc.includes('maintenance workshop') && m.status === 'UNDER_MAINTENANCE');
  }).length;

  // Strictly this week's breakdown status log entries (from asset_logs where status entered/left BREAKDOWN)
  const weeklyBreakdownLogs = assetLogs.filter((log) => {
    const involvesBreakdown =
      String(log.newStatus || '').toUpperCase() === 'BREAKDOWN' ||
      String(log.previousStatus || '').toUpperCase() === 'BREAKDOWN';
    return involvesBreakdown && inDayRange(log.changedAt, weekStart, weekEnd);
  });

  // Strictly this week's reported breakdown tickets
  const weeklyBreakdownTickets = repairs
    .filter((ticket) => inDayRange(ticket.reportedAt, weekStart, weekEnd))
    .sort((a, b) => String(b.reportedAt || '').localeCompare(String(a.reportedAt || '')));

  return {
    companyName: db.companyName,
    companySlug: db.tenant,
    weekStart,
    weekEnd,
    nextWeekEnd,
    totalMachines: machines.length,
    activeMachines,
    idleMachines,
    upcomingPpmCount,
    overduePpmCount,
    pendingRelocationsCount,
    approvedRelocationsWeekCount,
    serviceStationInwardCount,
    weeklyBreakdownLogs,
    weeklyBreakdownTickets,
  };
}

export function buildWeeklyEscalationPdf(metrics: WeeklyEscalationMetrics): Buffer {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;

  // Header
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 84, 'F');
  doc.setTextColor(148, 163, 184);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text('MAINTENANCE MODULE  |  WEEKLY BREAKDOWN STATUS HISTORY', margin, 28);
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.text(`${metrics.companyName} — Breakdown Status History`, margin, 52);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(203, 213, 225);
  doc.setFontSize(10);
  doc.text(`Reporting week: ${metrics.weekStart} to ${metrics.weekEnd} (IST)`, margin, 70);

  let y = 112;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text(`Breakdown Status Log (${metrics.weekStart} to ${metrics.weekEnd})`, margin, y);

  const statusLogRows = metrics.weeklyBreakdownLogs.map((log, idx) => {
    const rec = log as unknown as Record<string, unknown>;
    return [
      String(idx + 1),
      String(log.machineId || '-'),
      String(log.previousStatus || '-'),
      String(log.newStatus || '-'),
      fmtDateTimeIst(log.changedAt),
      [log.zone, log.line, log.stationNo].filter(Boolean).join(' / ') || '-',
      [rec.changedBy || rec.updatedBy, rec.reason].filter(Boolean).join(' — ') || '-',
    ];
  });

  autoTable(doc, {
    startY: y + 8,
    head: [['#', 'Machine ID', 'From Status', 'To Status', 'Date / Time (IST)', 'Location', 'Logged By / Reason']],
    body: statusLogRows.length
      ? statusLogRows
      : [['-', '-', '-', '-', '-', '-', `No breakdown status log entries recorded during ${metrics.weekStart} to ${metrics.weekEnd}.`]],
    theme: 'grid',
    headStyles: { fillColor: [185, 28, 28], textColor: 255, fontSize: 8 },
    bodyStyles: { fontSize: 8, textColor: [30, 41, 59] },
    margin: { left: margin, right: margin },
  });

  const lastAfterLogs = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable;
  y = (lastAfterLogs?.finalY ?? 180) + 26;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text(`Weekly Breakdown Tickets (${metrics.weekStart} to ${metrics.weekEnd})`, margin, y);

  const ticketRows = metrics.weeklyBreakdownTickets.map((ticket, idx) => {
    const rec = ticket as unknown as Record<string, unknown>;
    return [
      String(idx + 1),
      String(ticket.id || '-'),
      String(ticket.machineId || '-'),
      [ticket.unit, ticket.line].filter(Boolean).join(' / ') || '-',
      `${ticket.faultCategory || 'Breakdown'}: ${ticket.faultDetails || '-'}`,
      `${ticket.status || '-'} (${ticket.urgency || '-'})`,
      String(ticket.attendedBy || 'Unassigned'),
      fmtDateTimeIst(ticket.reportedAt),
      typeof rec.rootCause === 'string' && rec.rootCause.trim() ? rec.rootCause.trim() : String(ticket.actionTaken || '-'),
    ];
  });

  autoTable(doc, {
    startY: y + 8,
    head: [['#', 'Ticket ID', 'Machine', 'Unit / Line', 'Issue', 'Status', 'Assigned To', 'Reported', 'Root Cause / Action']],
    body: ticketRows.length
      ? ticketRows
      : [['-', '-', '-', '-', `No breakdown tickets reported during ${metrics.weekStart} to ${metrics.weekEnd}.`, '-', '-', '-', '-']],
    theme: 'grid',
    headStyles: { fillColor: [30, 64, 175], textColor: 255, fontSize: 7.5 },
    bodyStyles: { fontSize: 7.5, textColor: [30, 41, 59] },
    margin: { left: margin, right: margin },
  });

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(`${metrics.companyName} — Breakdown Status History (${metrics.weekStart} to ${metrics.weekEnd}, IST)`, margin, pageHeight - 24);
    doc.text(`Page ${i} of ${pages}`, pageWidth - margin - 48, pageHeight - 24);
  }

  return Buffer.from(doc.output('arraybuffer'));
}

const ESCALATION_PUSH_ROLES: UserRole[] = [
  'ADMIN',
  'ASSET_MANAGER',
  'CEO',
  'HEAD_MECHANIC_MANAGER',
  'SENIOR_MECHANIC',
  'SENIOR_ELECTRICIAN',
];

export async function sendWeeklyEscalationReport(
  db: TenantDb,
  options: WeeklyEscalationOptions
) {
  const metrics = await gatherWeeklyEscalationMetrics(db, {
    weekStart: options.weekStart,
    weekEnd: options.weekEnd,
  });
  const pdfBuffer = buildWeeklyEscalationPdf(metrics);
  const filename = `${metrics.companySlug}-weekly-escalation-${metrics.weekStart}-to-${metrics.weekEnd}.pdf`;

  const subject = `${metrics.companyName} — Weekly Escalation & Breakdown History (${metrics.weekStart} to ${metrics.weekEnd})`;
  const text = [
    `${metrics.companyName} — Weekly Maintenance Escalation (${metrics.weekStart} to ${metrics.weekEnd}, IST)`,
    '',
    `Total Active Machines: ${metrics.activeMachines} / ${metrics.totalMachines}`,
    `Upcoming PPM Schedules (next 7d): ${metrics.upcomingPpmCount} (Overdue: ${metrics.overduePpmCount})`,
    `Total Idle Machines: ${metrics.idleMachines}`,
    `Relocation Machines: ${metrics.pendingRelocationsCount} pending / ${metrics.approvedRelocationsWeekCount} approved this week`,
    `Service Station Inward Machines: ${metrics.serviceStationInwardCount}`,
    `Breakdown Status Logs (this week): ${metrics.weeklyBreakdownLogs.length}`,
    `Breakdown Tickets (this week): ${metrics.weeklyBreakdownTickets.length}`,
    '',
    'The attached PDF includes the summary table and this week only breakdown history report.',
  ].join('\n');

  const html = `
    <div style="font-family:Segoe UI,Arial,sans-serif;max-width:640px;margin:0 auto;padding:24px;background:#f8fafc;color:#0f172a">
      <div style="background:#0f172a;color:#fff;padding:18px 22px;border-radius:12px">
        <div style="font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#94a3b8">Maintenance Module • Weekly Escalation</div>
        <h2 style="margin:6px 0 4px;font-size:19px">${escapeHtml(metrics.companyName)} — Weekly Summary &amp; Breakdown Report</h2>
        <div style="font-size:12px;color:#cbd5e1">Week: ${escapeHtml(metrics.weekStart)} to ${escapeHtml(metrics.weekEnd)} (IST)</div>
      </div>
      <table style="width:100%;border-collapse:collapse;margin-top:16px;background:#fff;border:1px solid #cbd5e1;font-size:13px">
        <thead>
          <tr style="background:#1e293b;color:#fff">
            <th style="padding:9px 12px;text-align:left">Metric</th>
            <th style="padding:9px 12px;text-align:right">Count</th>
            <th style="padding:9px 12px;text-align:left">Notes</th>
          </tr>
        </thead>
        <tbody>
          <tr><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0">Total Active Machines</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700">${metrics.activeMachines}</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#64748b">Out of ${metrics.totalMachines} registered</td></tr>
          <tr><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0">Upcoming PPM Schedules (7d)</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700">${metrics.upcomingPpmCount}</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#64748b">Overdue: ${metrics.overduePpmCount}</td></tr>
          <tr><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0">Total Idle Machines</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700">${metrics.idleMachines}</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#64748b">Marked IDLE</td></tr>
          <tr><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0">Relocation Machines</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700">${metrics.pendingRelocationsCount}</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#64748b">Pending (${metrics.approvedRelocationsWeekCount} approved this week)</td></tr>
          <tr><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0">Service Station Inward Machines</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700">${metrics.serviceStationInwardCount}</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#64748b">At Service Station / Workshop</td></tr>
          <tr><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0">Breakdown Status Logs (This Week)</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700">${metrics.weeklyBreakdownLogs.length}</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#64748b">${escapeHtml(metrics.weekStart)} to ${escapeHtml(metrics.weekEnd)}</td></tr>
          <tr><td style="padding:8px 12px">Breakdown Tickets (This Week)</td><td style="padding:8px 12px;text-align:right;font-weight:700">${metrics.weeklyBreakdownTickets.length}</td><td style="padding:8px 12px;color:#64748b">Only this week in PDF</td></tr>
        </tbody>
      </table>
      <p style="margin-top:14px;font-size:13px;color:#334155">Attached PDF: <strong>${escapeHtml(filename)}</strong> — contains only this week's breakdown status history.</p>
    </div>
  `;

  const mailResult = await sendMail({
    to: options.to,
    cc: options.cc,
    subject,
    text,
    html,
    attachments: [
      {
        filename,
        content: pdfBuffer,
        contentType: 'application/pdf',
      },
    ],
  });

  let pushDispatched = false;
  try {
    await sendCompanyPushNotification(
      db,
      {
        roles: ESCALATION_PUSH_ROLES,
        excludeUserId: options.actorId,
      },
      {
        title: `Weekly escalation report: ${metrics.companyName}`,
        body: `Active: ${metrics.activeMachines} · Idle: ${metrics.idleMachines} · PPM (7d): ${metrics.upcomingPpmCount} · Breakdowns (week): ${metrics.weeklyBreakdownLogs.length + metrics.weeklyBreakdownTickets.length}.`,
        data: {
          type: 'WEEKLY_ESCALATION_REPORT',
          weekStart: metrics.weekStart,
          weekEnd: metrics.weekEnd,
          url: `/${metrics.companySlug}/dashboard/messages`,
        },
      }
    );
    pushDispatched = true;
  } catch (err) {
    console.warn('Weekly escalation push notification failed:', err);
  }

  return {
    mail: mailResult,
    attachment: filename,
    attachmentBytes: pdfBuffer.length,
    pushDispatched,
    metrics: {
      companyName: metrics.companyName,
      weekStart: metrics.weekStart,
      weekEnd: metrics.weekEnd,
      activeMachines: metrics.activeMachines,
      idleMachines: metrics.idleMachines,
      upcomingPpmCount: metrics.upcomingPpmCount,
      overduePpmCount: metrics.overduePpmCount,
      pendingRelocationsCount: metrics.pendingRelocationsCount,
      approvedRelocationsWeekCount: metrics.approvedRelocationsWeekCount,
      serviceStationInwardCount: metrics.serviceStationInwardCount,
      weeklyBreakdownLogsCount: metrics.weeklyBreakdownLogs.length,
      weeklyBreakdownTicketsCount: metrics.weeklyBreakdownTickets.length,
    },
  };
}
