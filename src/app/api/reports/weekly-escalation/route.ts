import { NextResponse } from 'next/server';
import { getDatabase, TenantError } from '@/lib/mongodb';
import { normalizeRole } from '@/lib/constants/roles';
import { sendWeeklyEscalationReport } from '@/lib/services/weeklyEscalationService';

export const dynamic = 'force-dynamic';

const ALLOWED_ROLES = new Set(['ADMIN', 'ASSET_MANAGER', 'CEO', 'HEAD_MECHANIC_MANAGER']);

export async function POST(req: Request) {
  try {
    const db = await getDatabase(req);
    const role = normalizeRole(db.sessionUser?.role);
    if (!ALLOWED_ROLES.has(role)) {
      throw new TenantError('Only Admin, Asset Manager, CEO, or Head Mechanic Manager can send weekly escalation reports.', 403);
    }

    const body = await req.json().catch(() => null);
    const to = body?.to;
    if (!to || (Array.isArray(to) && to.length === 0)) {
      return NextResponse.json({ error: 'Provide at least one recipient email in "to".' }, { status: 400 });
    }

    const result = await sendWeeklyEscalationReport(db, {
      to,
      cc: body.cc,
      weekStart: typeof body.weekStart === 'string' ? body.weekStart.trim() : undefined,
      weekEnd: typeof body.weekEnd === 'string' ? body.weekEnd.trim() : undefined,
      actorId: db.sessionUser?.uid,
    });

    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof TenantError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    const message = error instanceof Error ? error.message : 'Failed to send weekly escalation report.';
    console.error('Weekly escalation report failed:', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
