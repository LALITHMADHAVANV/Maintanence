import type { TnaRow } from './tna';
import { formatDuration } from './dailyTicketReport';

export const tnaExportColumns = ['#', 'Reported / Started (IST)', 'Type', 'Machine & Location', 'Issue / Task Details', 'Current Status', 'Attending Technician', 'Downtime', 'Action'];

function timestamp(value?: string | null) {
  if (!value) return '-';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }).format(date) : '-';
}

export function tnaExportRecords(rows: TnaRow[]) {
  return rows.map((row, index) => [String(index + 1), `${timestamp(row.reportedAt)}\nStarted: ${timestamp(row.startedAt)}`, row.type,
    [row.machineId, row.machineName, row.location].filter(Boolean).join('\n'), row.details || '-', row.status.replaceAll('_', ' '), row.technician,
    formatDuration(row.downtime), row.completed ? 'Completed' : 'Pending']);
}

export async function downloadTna(format: 'pdf' | 'excel', rows: TnaRow[], start: string, end: string) {
  const records = tnaExportRecords(rows);
  const dateRange = `Date range: ${start} to ${end} (IST)`;
  const filename = `Breakdown-Status-${start}-to-${end}`;
  if (format === 'excel') {
    const XLSX = await import('xlsx');
    // Strings remain text cells, including values beginning with =, +, -, or @.
    const sheet = XLSX.utils.aoa_to_sheet([[dateRange], [], tnaExportColumns, ...records]);
    sheet['!cols'] = [6, 29, 14, 35, 60, 19, 26, 16, 16].map(wch => ({ wch }));
    sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 8 } }];
    sheet['!autofilter'] = { ref: `A3:I${records.length + 3}` };
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'Breakdown Status');
    XLSX.writeFile(workbook, `${filename}.xlsx`);
  } else {
    const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
    const document = new jsPDF({ orientation: 'landscape', format: 'a3' });
    document.setFontSize(10);
    document.text(dateRange, 12, 12);
    autoTable(document, {
      head: [tnaExportColumns], body: records, startY: 18, margin: 12,
      theme: 'grid', styles: { fontSize: 8, cellPadding: 2.5, overflow: 'linebreak', valign: 'top' },
      headStyles: { fillColor: [30, 41, 59], textColor: 255 },
      columnStyles: { 0: { cellWidth: 10 }, 1: { cellWidth: 40 }, 2: { cellWidth: 21 }, 3: { cellWidth: 55 }, 4: { cellWidth: 80 }, 5: { cellWidth: 35 }, 6: { cellWidth: 50 }, 7: { cellWidth: 30 }, 8: { cellWidth: 40 } },
      showHead: 'everyPage', rowPageBreak: 'avoid',
    });
    document.save(`${filename}.pdf`);
  }
}
