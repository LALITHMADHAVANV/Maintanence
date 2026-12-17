import { after, NextResponse } from 'next/server';
import { getCompanyDatabase, TenantError } from '@/lib/mongodb';
import { Machine, RepairTicket } from '@/types/cmms';
import { randomUUID } from 'node:crypto';
import { sendTelegramAlert } from '@/lib/services/telegramService';
import { notifyBreakdownPush, notifyUnitRelocationPush } from '@/lib/services/pushNotificationService';
import { isTechnicalRole } from '@/lib/constants/roles';
import { normalizeUnit } from '@/lib/constants/units';

export const dynamic = 'force-dynamic';

const assetLabel = {
  _id: 0, id: 1, name: 1, brand: 1, model: 1, category: 1,
  type: 1, typeName: 1, status: 1, unit: 1, area: 1, zone: 1,
  department: 1, currentLine: 1, stationNo: 1,
  previousLine: 1, previousStation: 1, previousUnit: 1, lastMovedAt: 1,
} as const;

// QR visitors can read one asset's label details.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const companySlug = params.get('company') || '';
  const id = params.get('id') || '';
  if (!/^[a-z0-9_-]{1,80}$/i.test(companySlug) || !id || id.length > 200) {
    return NextResponse.json({ error: 'A company QR code and asset ID are required.' }, { status: 400 });
  }
  try {
    const { db } = await getCompanyDatabase(companySlug);
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const machine = await db.collection<Machine>('machines').findOne(
      { id: { $regex: `^${escapedId}$`, $options: 'i' } },
      { projection: assetLabel }
    );
    if (!machine) return NextResponse.json({ error: 'Asset not found.' }, { status: 404 });
    const escapedMachineId = String(machine.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const [lastRepair, ppmSchedules, rawTechnicians, pendingUnitRelocation] = await Promise.all([
      db.collection<RepairTicket>('repair_tickets').findOne(
        { machineId: { $regex: `^${escapedMachineId}$`, $options: 'i' } },
        {
          projection: { _id: 0, id: 1, machineId: 1, faultCategory: 1, faultDetails: 1, status: 1, reportedAt: 1, attendedBy: 1, actionTaken: 1, completedAt: 1, resolvedAt: 1 },
          sort: { reportedAt: -1, _id: -1 },
        },
      ),
      db.collection('ppm_schedules').find(
        { machineId: { $regex: `^${escapedMachineId}$`, $options: 'i' } },
        {
          projection: { _id: 0, id: 1, machineId: 1, task: 1, frequency: 1, intervalDays: 1, lastServiced: 1, nextDue: 1, status: 1, assignedTo: 1, completedAt: 1, technicianNotes: 1 },
          sort: { nextDue: 1, _id: -1 },
        },
      ).toArray(),
      db.collection('users').find(
        { status: { $ne: 'INACTIVE' } },
        { projection: { _id: 0, name: 1, role: 1, unit: 1 } },
      ).toArray(),
      db.collection('unit_relocation_requests').findOne(
        { machineId: { $regex: `^${escapedMachineId}$`, $options: 'i' }, status: 'PENDING' },
        { projection: { _id: 0, id: 1, currentUnit: 1, targetUnit: 1, requestedAt: 1, requestedBy: 1, status: 1 } },
      ),
    ]);
    const technicians = rawTechnicians
      .filter((technician) => isTechnicalRole(technician.role) && typeof technician.name === 'string' && technician.name.trim())
      .map((technician) => ({
        name: technician.name.trim(),
        role: technician.role,
        unit: technician.unit || 'All Units',
      }));
    return NextResponse.json(
      { success: true, data: machine, lastRepair, ppmSchedules, technicians, pendingUnitRelocation },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    if (error instanceof TenantError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('Public asset scan failed:', error);
    return NextResponse.json({ error: 'Unable to load this asset. Please try again.' }, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    return NextResponse.json({ error: 'Send relocation details as JSON.' }, { status: 415 });
  }
  const params = new URL(request.url).searchParams;
  const companySlug = params.get('company') || '';
  const id = params.get('id') || '';
  const input = await request.json().catch(() => null);
  if (!/^[a-z0-9_-]{1,80}$/i.test(companySlug) || !id || id.length > 200) {
    return NextResponse.json({ error: 'A company QR code and asset ID are required.' }, { status: 400 });
  }
  if (input?.action === 'breakdown') return reportBreakdown(companySlug, id, input, new URL(request.url).origin);
  if (input?.action === 'ppm') return recordPreventiveMaintenance(companySlug, id, input);
  if (input?.action === 'unit-relocation-request') return requestUnitRelocation(companySlug, id, input);
  const targetLine = input?.targetLine;
  const station = typeof input?.station === 'string' ? input.station.trim() : '';
  const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
  if (typeof targetLine !== 'string' || !/^(Line 0[1-8]|Buffer Workshop)$/.test(targetLine) ||
    station.length > 80 || reason.length > 300) {
    return NextResponse.json({ error: 'Select a valid destination and enter a short station and reason.' }, { status: 400 });
  }

  try {
    const { db } = await getCompanyDatabase(companySlug);
    const machines = db.collection<Machine>('machines');
    const machine = await machines.findOne({ id });
    if (!machine) return NextResponse.json({ error: 'Asset not found.' }, { status: 404 });
    if (machine.status === 'SCRAP') return NextResponse.json({ error: 'Sign in to move a decommissioned asset.' }, { status: 403 });

    const stationNo = station || 'Station 01';
    if (machine.currentLine === targetLine && machine.stationNo === stationNo) {
      return NextResponse.json({ success: true, data: await machines.findOne({ _id: machine._id }, { projection: assetLabel }) });
    }
    const movedBy = typeof input?.movedBy === 'string' && input.movedBy.trim() ? input.movedBy.trim().slice(0, 120) : 'Guest QR scan';
    const movement = {
      fromLine: machine.currentLine,
      fromStation: machine.stationNo || 'Station 01',
      toLine: targetLine,
      toStation: stationNo,
      movedAt: new Date().toISOString(),
      movedBy,
      reason: reason || 'Floor line balancing',
    };
    const updated = await machines.findOneAndUpdate(
      {
        _id: machine._id,
        lastMovedAt: machine.lastMovedAt ?? { $exists: false },
        currentLine: machine.currentLine,
        stationNo: machine.stationNo,
        status: { $ne: 'SCRAP' },
      },
      {
        $set: {
          currentLine: targetLine as Machine['currentLine'], stationNo,
          previousLine: movement.fromLine, previousStation: movement.fromStation,
          lastMovedAt: movement.movedAt, lastMovedBy: movement.movedBy, lastMovedReason: movement.reason,
        },
        $push: { relocationHistory: { $each: [movement], $position: 0 } },
      },
      { returnDocument: 'after', projection: assetLabel },
    );
    if (!updated) return NextResponse.json({ error: 'This asset was updated. Refresh and try again.' }, { status: 409 });
    return NextResponse.json({ success: true, data: updated });
  } catch (error) {
    if (error instanceof TenantError) return NextResponse.json({ error: error.message }, { status: error.statusCode });
    console.error('QR relocation failed:', error);
    return NextResponse.json({ error: 'Unable to save this move. Please try again.' }, { status: 503 });
  }
}

async function requestUnitRelocation(companySlug: string, id: string, input: Record<string, unknown>) {
  const targetUnit = typeof input.targetUnit === 'string' ? input.targetUnit.trim() : '';
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  const requestedBy = typeof input.requestedBy === 'string' && input.requestedBy.trim()
    ? input.requestedBy.trim().slice(0, 120)
    : 'QR scan';
  const allowedUnits: string[] = ['UNIT - 1', 'UNIT-2'];
  if (!targetUnit || targetUnit.length > 80 || reason.length > 300) {
    return NextResponse.json({ error: 'Select a valid destination unit and keep the reason under 300 characters.' }, { status: 400 });
  }

  try {
    const { db, company } = await getCompanyDatabase(companySlug);
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const machine = await db.collection<Machine>('machines').findOne({ id: { $regex: `^${escapedId}$`, $options: 'i' } });
    if (!machine) return NextResponse.json({ error: 'Asset not found.' }, { status: 404 });
    if (machine.status === 'SCRAP') return NextResponse.json({ error: 'This asset is decommissioned.' }, { status: 409 });
    const knownUnits = new Set(
      [
        ...allowedUnits,
        ...(await db.collection('machines').distinct('unit')),
        ...(await db.collection('users').distinct('unit')),
      ]
        .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
        .map((value) => normalizeUnit(value))
        .filter((norm) => norm && norm !== 'allunits' && norm !== 'all')
    );
    if (!knownUnits.has(normalizeUnit(targetUnit))) {
      return NextResponse.json({ error: 'Select a valid destination unit.' }, { status: 400 });
    }
    const currentUnit = machine.unit || 'UNIT - 1';
    if (normalizeUnit(currentUnit) === normalizeUnit(targetUnit)) {
      return NextResponse.json({ error: 'Choose a different destination unit.' }, { status: 400 });
    }

    const requests = db.collection('unit_relocation_requests');
    const existing = await requests.findOne({ machineId: machine.id, status: 'PENDING' });
    if (existing) return NextResponse.json({ error: 'This asset already has a pending unit relocation request.' }, { status: 409 });

    const requestId = `UNIT-MOVE-${randomUUID()}`;
    await requests.insertOne({
      id: requestId,
      machineId: machine.id,
      machineName: machine.name || machine.model || machine.id,
      machineType: machine.typeName || machine.type,
      zone: machine.zone || '',
      currentUnit,
      targetUnit,
      currentLine: machine.currentLine,
      currentStationNo: machine.stationNo || '',
      machineLastMovedAt: machine.lastMovedAt ?? null,
      reason,
      requestedAt: new Date().toISOString(),
      requestedBy,
      status: 'PENDING',
      company: company.name,
      companySlug: company.slug,
    });

    after(async () => {
      try {
        await notifyUnitRelocationPush(
          { db, companySlug: company.slug },
          {
            requestId,
            machineId: machine.id,
            fromUnit: currentUnit,
            toUnit: targetUnit,
            status: 'PENDING',
            requestedBy,
          }
        );
      } catch (error) {
        console.warn('Error sending native push notification for unit relocation request:', error);
      }
    });

    return NextResponse.json({ success: true, requestId, status: 'PENDING' }, { status: 201 });
  } catch (error) {
    if (error instanceof TenantError) return NextResponse.json({ error: error.message }, { status: error.statusCode });
    console.error('QR unit relocation request failed:', error);
    return NextResponse.json({ error: 'Unable to submit the unit relocation request. Please try again.' }, { status: 503 });
  }
}

async function reportBreakdown(companySlug: string, id: string, input: Record<string, unknown>, appUrl: string) {
  const faultCategory = typeof input.faultCategory === 'string' ? input.faultCategory.trim() : '';
  const notes = typeof input.notes === 'string' ? input.notes.trim() : '';
  const requestedAttender = typeof input.attendedBy === 'string' ? input.attendedBy.trim().slice(0, 120) : '';
  const { urgency } = input;
  if (!faultCategory || faultCategory.length > 160 || notes.length > 1000 || (urgency !== 'CRITICAL' && urgency !== 'WARNING')) {
    return NextResponse.json({ error: 'Select a defect and severity, and keep notes under 1,000 characters.' }, { status: 400 });
  }

  try {
    const { db, company } = await getCompanyDatabase(companySlug);
    const machines = db.collection<Machine>('machines');
    const machine = await machines.findOne({ id });
    if (!machine) return NextResponse.json({ error: 'Asset not found.' }, { status: 404 });
    if (machine.status === 'SCRAP') return NextResponse.json({ error: 'This asset is decommissioned.' }, { status: 409 });

    let attendedBy: string | null = null;
    if (requestedAttender) {
      const activeTechnicians = await db.collection('users').find(
        { status: { $ne: 'INACTIVE' } },
        { projection: { _id: 0, name: 1, role: 1 } },
      ).toArray();
      const technician = activeTechnicians.find((candidate) =>
        isTechnicalRole(candidate.role) &&
        typeof candidate.name === 'string' &&
        candidate.name.trim().toLowerCase() === requestedAttender.toLowerCase()
      );
      if (!technician) {
        return NextResponse.json({ error: 'Select an active mechanic or technician from the list.' }, { status: 400 });
      }
      attendedBy = technician.name.trim();
    }

    const reportedAt = new Date().toISOString();
    const ticketId = `WO-${randomUUID()}`;
    const faultDetails = notes || 'Logged via QR sticker scan on production floor.';
    const reportedBy = typeof input.reportedBy === 'string' && input.reportedBy.trim() ? input.reportedBy.trim().slice(0, 120) : 'Guest QR scan';
    await db.collection('repair_tickets').insertOne({
      id: ticketId, machineId: machine.id, machineType: machine.typeName || machine.type,
      line: machine.currentLine, unit: machine.unit, company: company.name, companySlug: company.slug,
      reportedAt, reportedBy, faultCategory, faultDetails, urgency,
      status: attendedBy ? 'ASSIGNED' : 'PENDING', attendedBy,
      ...(attendedBy ? { assignedBy: reportedBy } : {}),
    });

    try {
      await machines.updateOne({ _id: machine._id, status: { $ne: 'SCRAP' } }, { $set: { status: 'BREAKDOWN', updatedAt: reportedAt } });
      await sendTelegramAlert({
        companySlug: company.slug, appUrl, category: 'BREAKDOWN', ticketId, title: faultCategory,
        unit: machine.unit || 'UNIT - 1', machineId: machine.id, machineName: machine.model || machine.name || machine.id,
        line: machine.currentLine || 'Line 01', zone: machine.zone || machine.area || 'Sewing Floor',
        issue: faultDetails, severity: urgency === 'CRITICAL' ? 'CRITICAL' : 'HIGH',
        assignedTo: attendedBy || undefined, timestamp: reportedAt,
      });
    } catch (error) {
      console.warn('QR breakdown follow-up failed:', error);
    }

    after(async () => {
      try {
        await notifyBreakdownPush(
          { db, companySlug: company.slug },
          {
            ticketId,
            machineId: machine.id,
            line: machine.currentLine,
            unit: machine.unit,
            urgency,
            issue: faultCategory,
            assignedTo: attendedBy,
            sourceLabel: 'QR',
          }
        );
      } catch (error) {
        console.warn('Error sending native push notification for QR breakdown:', error);
      }
    });
    return NextResponse.json({ success: true, ticketId }, { status: 201 });
  } catch (error) {
    if (error instanceof TenantError) return NextResponse.json({ error: error.message }, { status: error.statusCode });
    console.error('QR breakdown report failed:', error);
    return NextResponse.json({ error: 'Unable to submit this report. Please try again.' }, { status: 503 });
  }
}

async function recordPreventiveMaintenance(companySlug: string, id: string, input: Record<string, unknown>) {
  const scheduleId = typeof input.scheduleId === 'string' ? input.scheduleId.trim() : '';
  const task = typeof input.task === 'string' && input.task.trim()
    ? input.task.trim().slice(0, 160)
    : 'Routine Preventative Maintenance & Lubrication';
  const frequency = input.frequency === 'Weekly' || input.frequency === '6-Month' ? input.frequency : 'Monthly';
  const intervalDays = frequency === 'Weekly' ? 7 : frequency === '6-Month' ? 180 : 30;
  const performedBy = typeof input.performedBy === 'string' && input.performedBy.trim()
    ? input.performedBy.trim().slice(0, 120)
    : 'QR Floor Technician';
  const notes = typeof input.notes === 'string' ? input.notes.trim().slice(0, 1000) : '';

  try {
    const { db, company } = await getCompanyDatabase(companySlug);
    const machine = await db.collection<Machine>('machines').findOne({ id });
    if (!machine) return NextResponse.json({ error: 'Asset not found.' }, { status: 404 });

    const now = new Date();
    const todayKey = now.toISOString().slice(0, 10);
    const nextDate = new Date(now.getTime() + intervalDays * 86400000).toISOString().slice(0, 10);
    const completedAt = now.toISOString();

    if (scheduleId) {
      await db.collection('ppm_schedules').updateOne(
        { id: scheduleId, machineId: machine.id },
        {
          $set: {
            status: 'COMPLETED',
            lastServiced: todayKey,
            nextDue: nextDate,
            completedAt,
            assignedTo: performedBy,
            technicianNotes: notes || 'Completed via QR scan.',
          },
        }
      );
      const updated = await db.collection('ppm_schedules').findOne({ id: scheduleId }, { projection: { _id: 0 } });
      return NextResponse.json({ success: true, ppm: updated }, { status: 200 });
    }

    const newPpm = {
      id: `PPM-${machine.id}-${randomUUID().slice(0, 6).toUpperCase()}`,
      machineId: machine.id,
      unit: machine.unit || 'UNIT - 1',
      company: company.name,
      companySlug: company.slug,
      task,
      frequency,
      intervalDays,
      lastServiced: todayKey,
      nextDue: nextDate,
      status: 'COMPLETED',
      assignedTo: performedBy,
      assignedBy: performedBy,
      completedAt,
      technicianNotes: notes || 'Completed via QR scan.',
    };
    await db.collection('ppm_schedules').insertOne(newPpm);
    return NextResponse.json({ success: true, ppm: newPpm }, { status: 201 });
  } catch (error) {
    if (error instanceof TenantError) return NextResponse.json({ error: error.message }, { status: error.statusCode });
    console.error('QR PPM submission failed:', error);
    return NextResponse.json({ error: 'Unable to record preventive maintenance. Please try again.' }, { status: 503 });
  }
}
