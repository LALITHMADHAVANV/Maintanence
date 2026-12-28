import { NextResponse } from 'next/server';
import { getDatabase, TenantError } from '@/lib/mongodb';
import { normalizeRole } from '@/lib/constants/roles';

export const dynamic = 'force-dynamic';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmailList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const valid = input
    .map((v) => String(v || '').trim().toLowerCase())
    .filter((v) => v && EMAIL_PATTERN.test(v));
  return [...new Set(valid)];
}

export async function GET(req: Request) {
  try {
    const db = await getDatabase(req);
    const role = normalizeRole(db.sessionUser?.role);
    if (role !== 'ADMIN') {
      throw new TenantError('Only Administrators can view email escalation settings.', 403);
    }

    const doc = await db.collection('settings').findOne({ key: 'email_escalation' });
    return NextResponse.json({
      success: true,
      enabled: doc ? Boolean(doc.enabled) : true,
      to: Array.isArray(doc?.to) ? doc.to : [],
      cc: Array.isArray(doc?.cc) ? doc.cc : [],
      schedule: 'Every Monday at 08:30 AM IST',
      updatedAt: doc?.updatedAt || null,
      updatedBy: doc?.updatedBy || null,
    });
  } catch (error) {
    if (error instanceof TenantError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('Failed to load email escalation settings:', error);
    return NextResponse.json({ error: 'Unable to load email escalation settings.' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const db = await getDatabase(req);
    const role = normalizeRole(db.sessionUser?.role);
    if (role !== 'ADMIN') {
      throw new TenantError('Only Administrators can update email escalation settings.', 403);
    }

    const body = await req.json().catch(() => null);
    const to = normalizeEmailList(body?.to);
    const cc = normalizeEmailList(body?.cc);
    const enabled = Boolean(body?.enabled);

    const invalidTo = Array.isArray(body?.to)
      ? body.to.map((v: unknown) => String(v || '').trim()).filter((v: string) => v && !EMAIL_PATTERN.test(v))
      : [];
    const invalidCc = Array.isArray(body?.cc)
      ? body.cc.map((v: unknown) => String(v || '').trim()).filter((v: string) => v && !EMAIL_PATTERN.test(v))
      : [];

    if (invalidTo.length > 0 || invalidCc.length > 0) {
      return NextResponse.json(
        { error: `Invalid email address(es): ${[...invalidTo, ...invalidCc].join(', ')}` },
        { status: 400 }
      );
    }

    const now = new Date().toISOString();
    const updatedBy = db.sessionUser?.name || db.sessionUser?.uid || 'Admin';

    await db.collection('settings').updateOne(
      { key: 'email_escalation' },
      {
        $set: {
          key: 'email_escalation',
          enabled,
          to,
          cc,
          updatedAt: now,
          updatedBy,
        },
      },
      { upsert: true }
    );

    return NextResponse.json({
      success: true,
      enabled,
      to,
      cc,
      schedule: 'Every Monday at 08:30 AM IST',
      updatedAt: now,
      updatedBy,
    });
  } catch (error) {
    if (error instanceof TenantError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('Failed to save email escalation settings:', error);
    return NextResponse.json({ error: 'Unable to save email escalation settings.' }, { status: 500 });
  }
}
