import { after, NextResponse } from 'next/server';
import type { ClientSession, Document } from 'mongodb';
import { getDatabase, getMongoClient, TenantError } from '@/lib/mongodb';
import { normalizeRole } from '@/lib/constants/roles';
import { normalizeUnit } from '@/lib/constants/units';
import { normalizeMachineLocation } from '@/lib/machineZone';
import { notifyUnitRelocationPush } from '@/lib/services/pushNotificationService';
import type { Machine, UnitRelocationRequest } from '@/types/cmms';

export const dynamic = 'force-dynamic';

function assertReviewer(role?: string) {
  if (!['ADMIN', 'HEAD_MECHANIC_MANAGER'].includes(normalizeRole(role))) {
    throw new TenantError('Only the Head Mechanic Manager or Admin can review unit relocation requests.', 403);
  }
}

export async function GET(request: Request) {
  try {
    const db = await getDatabase(request);
    assertReviewer(db.sessionUser?.role);
    const requests = await db.rawCollection<UnitRelocationRequest & Document>('unit_relocation_requests')
      .find({}, { projection: { _id: 0 } })
      .sort({ requestedAt: -1 })
      .toArray();
    return NextResponse.json({ success: true, requests }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof TenantError) return NextResponse.json({ error: error.message }, { status: error.statusCode });
    console.error('Unit relocation requests could not be loaded:', error);
    return NextResponse.json({ error: 'Unable to load unit relocation requests.' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    return NextResponse.json({ error: 'Send the review decision as JSON.' }, { status: 415 });
  }

  const input = await request.json().catch(() => null);
  const id = typeof input?.id === 'string' ? input.id.trim() : '';
  const decision = input?.decision;
  if (!id || id.length > 200 || (decision !== 'approve' && decision !== 'reject')) {
    return NextResponse.json({ error: 'Select a valid request and review decision.' }, { status: 400 });
  }

  let session: ClientSession | undefined;
  try {
    const db = await getDatabase(request);
    assertReviewer(db.sessionUser?.role);
    const actor = db.sessionUser!;
    const now = new Date().toISOString();
    let reviewedRequest: UnitRelocationRequest | null = null;
    session = (await getMongoClient()).startSession();
    await session.withTransaction(async () => {
      const requests = db.rawCollection<UnitRelocationRequest & Document>('unit_relocation_requests');
      const existing = await requests.findOne({ id, status: 'PENDING' }, { session });
      if (!existing) throw new TenantError('This request has already been reviewed or no longer exists.', 409);
      reviewedRequest = existing;

      const review = {
        status: decision === 'approve' ? 'APPROVED' : 'REJECTED',
        reviewedAt: now,
        reviewedBy: actor.name,
      } as const;
      const requestUpdate = await requests.updateOne(
        { _id: existing._id, status: 'PENDING' },
        { $set: review },
        { session },
      );
      if (!requestUpdate.matchedCount) throw new TenantError('This request has already been reviewed.', 409);

      if (decision === 'reject') return;

      const machines = db.rawCollection<Machine & Document>('machines');
      const machine = await machines.findOne({ id: existing.machineId }, { session });
      if (!machine || machine.status === 'SCRAP') {
        throw new TenantError('The asset is unavailable or decommissioned; the request was not approved.', 409);
      }
      const currentUnit = machine.unit || 'UNIT - 1';
      if (normalizeUnit(currentUnit) !== normalizeUnit(existing.currentUnit)
        || (machine.currentLine || '') !== (existing.currentLine || '')
        || (machine.stationNo || '') !== (existing.currentStationNo || '')
        || (machine.lastMovedAt ?? null) !== (existing.machineLastMovedAt ?? null)) {
        throw new TenantError('The asset unit or location changed after this request. Refresh and submit a new request.', 409);
      }

      const unitFilter = machine.unit === undefined
        ? { unit: { $exists: false } }
        : { unit: machine.unit };
      const stationFilter = machine.stationNo === undefined
        ? { stationNo: { $exists: false } }
        : { stationNo: machine.stationNo };
      const lastMovedAtFilter = machine.lastMovedAt === undefined
        ? { lastMovedAt: { $exists: false } }
        : { lastMovedAt: machine.lastMovedAt };
      const movement = {
        fromLine: machine.currentLine,
        fromStation: machine.stationNo || '',
        toLine: machine.currentLine,
        toStation: machine.stationNo || '',
        fromUnit: currentUnit,
        toUnit: existing.targetUnit,
        movedAt: now,
        movedBy: actor.name,
        reason: existing.reason || 'Approved unit relocation',
      };
      const targetNormUnit = normalizeUnit(existing.targetUnit);
      const resetPeacockZone = db.tenant === 'sahana' && targetNormUnit === 'unit1' && machine.zone === 'PEACOCK';
      const normalizedLocation = normalizeMachineLocation(
        {
          ...machine,
          unit: existing.targetUnit,
          ...(resetPeacockZone ? { zone: 'NETHAJI', area: 'NETHAJI', location: 'NETHAJI' } : {}),
        },
        db.tenant,
      );
      const moved = await machines.updateOne(
        {
          _id: machine._id,
          currentLine: existing.currentLine,
          status: { $ne: 'SCRAP' },
          ...unitFilter,
          ...stationFilter,
          ...lastMovedAtFilter,
        },
        {
          $set: {
            unit: existing.targetUnit,
            plant: existing.targetUnit,
            previousUnit: currentUnit,
            ...(normalizedLocation.zone !== undefined ? { zone: normalizedLocation.zone } : {}),
            ...(normalizedLocation.area !== undefined ? { area: normalizedLocation.area } : {}),
            ...(normalizedLocation.location !== undefined ? { location: normalizedLocation.location } : {}),
            lastMovedAt: now,
            lastMovedBy: actor.name,
            lastMovedReason: movement.reason,
            updatedAt: now,
            relocationHistory: [movement, ...(machine.relocationHistory || [])],
          },
        },
        { session },
      );
      if (!moved.matchedCount) throw new TenantError('The asset location changed. The request was not approved.', 409);

      // Keep active PPM schedules and open repair tickets synced with the machine's new unit.
      await db.rawCollection('ppm_schedules').updateMany(
        { machineId: machine.id, status: { $ne: 'COMPLETED' } },
        { $set: { unit: existing.targetUnit } },
        { session },
      );
      await db.rawCollection('repair_tickets').updateMany(
        { machineId: machine.id, status: { $ne: 'COMPLETED' } },
        { $set: { unit: existing.targetUnit } },
        { session },
      );
    });

    const finalStatus = decision === 'approve' ? 'APPROVED' : 'REJECTED';
    if (reviewedRequest) {
      const reqSnapshot: UnitRelocationRequest = reviewedRequest;
      after(async () => {
        try {
          await notifyUnitRelocationPush(db, {
            requestId: id,
            machineId: reqSnapshot.machineId,
            fromUnit: reqSnapshot.currentUnit,
            toUnit: reqSnapshot.targetUnit,
            status: finalStatus,
            requestedBy: reqSnapshot.requestedBy,
            reviewedBy: actor.name,
            actorId: actor.uid,
          });
        } catch (error) {
          console.warn('Error sending native push notification for unit relocation decision:', error);
        }
      });
    }

    return NextResponse.json({ success: true, id, status: finalStatus });
  } catch (error) {
    if (error instanceof TenantError) return NextResponse.json({ error: error.message }, { status: error.statusCode });
    console.error('Unit relocation review failed:', error);
    return NextResponse.json({ error: 'Unable to review this unit relocation request.' }, { status: 500 });
  } finally {
    if (session) await session.endSession();
  }
}
