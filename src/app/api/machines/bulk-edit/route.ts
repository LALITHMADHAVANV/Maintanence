import { NextResponse } from 'next/server';
import type { AnyBulkWriteOperation } from 'mongodb';
import { getDatabase, TenantError } from '@/lib/mongodb';
import { canManageOperations, normalizeRole } from '@/lib/constants/roles';
import { normalizeMachineLocation } from '@/lib/machineZone';
import type { Machine } from '@/types/cmms';

export const dynamic = 'force-dynamic';

const VALID_STATUSES = new Set(['ACTIVE', 'IDLE', 'BUFFER', 'BREAKDOWN', 'UNDER_MAINTENANCE', 'SCRAP']);
const VALID_CATEGORIES = new Set(['MACHINE', 'FURNITURE', 'TABLE', 'CHAIR', 'VEHICLE', 'UTILITY', 'LIGHT', 'FAN', 'APPLIANCE']);
const VALID_OWNERSHIP = new Set(['OWNED', 'LEASED', 'RENTED', '']);

const EDITABLE_STRING_FIELDS = [
  'name',
  'brand',
  'model',
  'serialNo',
  'type',
  'typeName',
  'unit',
  'zone',
  'currentLine',
  'stationNo',
  'motorType',
] as const;

interface BulkRowInput {
  id: string;
  updates: Record<string, unknown>;
}

function normalizePurchaseDate(raw: string): { value: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: '' };
  if (/^\d{4}$/.test(trimmed)) {
    const year = Number(trimmed);
    if (year < 1900 || year > 2100) {
      return { value: '', error: `Year ${trimmed} must be between 1900 and 2100.` };
    }
    return { value: `${year}-01-01` };
  }
  const d = new Date(trimmed);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed) || !Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== trimmed) {
    return { value: '', error: `Invalid date "${trimmed}". Use YYYY-MM-DD or YYYY.` };
  }
  return { value: trimmed };
}

export async function PATCH(req: Request) {
  try {
    const db = await getDatabase(req);
    const role = normalizeRole(db.sessionUser?.role);
    if (!canManageOperations(role)) {
      throw new TenantError('Your role does not have permission to bulk edit assets.', 403);
    }

    const body = await req.json().catch(() => null);
    const rows = Array.isArray(body?.rows) ? (body.rows as BulkRowInput[]) : [];
    if (rows.length === 0) {
      return NextResponse.json({ error: 'No edited rows provided.' }, { status: 400 });
    }
    if (rows.length > 1000) {
      return NextResponse.json({ error: 'You can save up to 1,000 rows at a time.' }, { status: 400 });
    }

    const ids = [...new Set(rows.map((r) => String(r?.id || '').trim()).filter(Boolean))];
    const existingList = await db.collection<Machine>('machines').find({ id: { $in: ids } }).toArray();
    const existingMap = new Map(existingList.map((m) => [m.id, m]));

    const operations: AnyBulkWriteOperation<Machine>[] = [];
    const errors: string[] = [];

    for (const row of rows) {
      const id = String(row?.id || '').trim();
      if (!id || !row?.updates || typeof row.updates !== 'object') continue;
      const existing = existingMap.get(id);
      if (!existing) {
        errors.push(`${id}: Asset not found.`);
        continue;
      }

      const safeUpdates: Record<string, unknown> = {};

      for (const field of EDITABLE_STRING_FIELDS) {
        if (Object.hasOwn(row.updates, field)) {
          const val = String(row.updates[field] ?? '').trim();
          safeUpdates[field] = val;
          if (field === 'type') {
            safeUpdates.typeName = val;
          }
        }
      }

      if (Object.hasOwn(row.updates, 'status')) {
        const status = String(row.updates.status ?? '').trim().toUpperCase();
        if (!VALID_STATUSES.has(status)) {
          errors.push(`${id}: Invalid status "${status}".`);
          continue;
        }
        safeUpdates.status = status;
      }

      if (Object.hasOwn(row.updates, 'category')) {
        const category = String(row.updates.category ?? '').trim().toUpperCase();
        if (!VALID_CATEGORIES.has(category)) {
          errors.push(`${id}: Invalid category "${category}".`);
          continue;
        }
        safeUpdates.category = category;
      }

      if (Object.hasOwn(row.updates, 'ownershipType')) {
        const ownership = String(row.updates.ownershipType ?? '').trim().toUpperCase();
        if (!VALID_OWNERSHIP.has(ownership)) {
          errors.push(`${id}: Invalid ownership "${ownership}".`);
          continue;
        }
        safeUpdates.ownershipType = ownership || undefined;
      }

      if (Object.hasOwn(row.updates, 'purchaseDate')) {
        const norm = normalizePurchaseDate(String(row.updates.purchaseDate ?? ''));
        if (norm.error) {
          errors.push(`${id}: ${norm.error}`);
          continue;
        }
        safeUpdates.purchaseDate = norm.value;
      }

      if (Object.hasOwn(row.updates, 'cost')) {
        const rawCost = row.updates.cost;
        const cost = rawCost === '' || rawCost === null || rawCost === undefined ? 0 : Number(rawCost);
        if (!Number.isFinite(cost) || cost < 0) {
          errors.push(`${id}: Cost must be a non-negative number.`);
          continue;
        }
        safeUpdates.cost = cost;
      }

      if (Object.keys(safeUpdates).length === 0) continue;

      const merged = normalizeMachineLocation({ ...existing, ...safeUpdates } as Machine, db.tenant);
      if (merged.zone !== undefined) safeUpdates.zone = merged.zone;
      if (merged.currentLine !== existing.currentLine || 'currentLine' in safeUpdates) safeUpdates.currentLine = merged.currentLine;
      if (merged.area !== existing.area) safeUpdates.area = merged.area;
      if (merged.location !== existing.location) safeUpdates.location = merged.location;
      safeUpdates.company = db.companyName;
      safeUpdates.companySlug = db.tenant;

      operations.push({
        updateOne: {
          filter: { id },
          update: { $set: safeUpdates },
        },
      });
    }

    if (operations.length === 0) {
      return NextResponse.json(
        { success: false, error: errors[0] || 'No valid changes to save.', errors },
        { status: 400 }
      );
    }

    const result = await db.collection<Machine>('machines').bulkWrite(operations, { ordered: false });

    return NextResponse.json({
      success: true,
      matched: result.matchedCount,
      updated: result.modifiedCount,
      savedRows: operations.length,
      errors,
    });
  } catch (err: unknown) {
    if (err instanceof TenantError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    console.error('API /machines/bulk-edit PATCH error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to save bulk edits.' },
      { status: 500 }
    );
  }
}
