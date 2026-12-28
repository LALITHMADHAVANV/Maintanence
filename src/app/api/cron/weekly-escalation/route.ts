import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { getCompanyDatabase, getMongoClient, TenantDb } from '@/lib/mongodb';
import { sendWeeklyEscalationReport } from '@/lib/services/weeklyEscalationService';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function isAuthorizedCron(req: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) return false;
  const token = auth.slice(7).trim();
  const a = Buffer.from(token);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function resolveCompanySlugs(): Promise<string[]> {
  const configured = (process.env.WEEKLY_ESCALATION_COMPANIES || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (configured.length > 0) return configured;

  const client = await getMongoClient();
  const registryDbName = (process.env.REGISTRY_DB_NAME || 'compliance_master').trim();
  const companies = await client
    .db(registryDbName)
    .collection('companies')
    .find({ status: { $ne: 'INACTIVE' } })
    .project({ slug: 1 })
    .toArray();
  return companies
    .map((c) => String(c.slug || '').trim().toLowerCase())
    .filter(Boolean);
}

async function runWeeklyEscalation(req: Request) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const envRecipients = (process.env.WEEKLY_ESCALATION_RECIPIENTS || '')
    .split(',')
    .map((email) => email.trim())
    .filter(Boolean);
  const envCcRecipients = (process.env.WEEKLY_ESCALATION_CC || '')
    .split(',')
    .map((email) => email.trim())
    .filter(Boolean);

  const slugs = await resolveCompanySlugs();
  const results: Array<{ company: string; ok: boolean; skipped?: boolean; attachment?: string; error?: string; pushDispatched?: boolean }> = [];

  for (const slug of slugs) {
    try {
      const { db, company } = await getCompanyDatabase(slug);
      const tenantDb = new TenantDb(db, company);
      const config = await tenantDb.collection('settings').findOne({ key: 'email_escalation' });

      if (config && config.enabled === false) {
        results.push({ company: slug, ok: true, skipped: true });
        continue;
      }

      const toList = Array.isArray(config?.to) && config.to.length > 0 ? config.to : envRecipients;
      const ccList = Array.isArray(config?.cc) && config.cc.length > 0 ? config.cc : envCcRecipients;

      if (toList.length === 0) {
        results.push({ company: slug, ok: true, skipped: true, error: 'No recipients configured.' });
        continue;
      }

      const sent = await sendWeeklyEscalationReport(tenantDb, {
        to: toList,
        cc: ccList.length ? ccList : undefined,
      });
      results.push({
        company: slug,
        ok: true,
        attachment: sent.attachment,
        pushDispatched: sent.pushDispatched,
      });
    } catch (error) {
      results.push({
        company: slug,
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to send weekly report.',
      });
    }
  }

  const allOk = results.every((r) => r.ok);
  return NextResponse.json({ success: allOk, results }, { status: allOk ? 200 : 207 });
}

export async function GET(req: Request) {
  return runWeeklyEscalation(req);
}

export async function POST(req: Request) {
  return runWeeklyEscalation(req);
}
