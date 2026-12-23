import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import type { AnyBulkWriteOperation } from 'mongodb';
import { getDatabase, TenantError } from '@/lib/mongodb';
import { canManageOperations, isTechnicalRole, normalizeRole } from '@/lib/constants/roles';
import { getZonesForUnit, hasAllUnitsAccess, matchesUnit } from '@/lib/constants/units';
import { normalizeMachineLocation } from '@/lib/machineZone';
import type { FactoryDepartment, Machine } from '@/types/cmms';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function PATCH(req: Request) {
  try {
    const db = await getDatabase(req);
    const role = normalizeRole(db.sessionUser?.role);
    const canBulkChange = isTechnicalRole(role) || canManageOperations(role);
    if (!canBulkChange) {
      throw new TenantError('Technical staff or operations manager access required.', 403, 'FORBIDDEN');
    }

    const body = await req.json().catch(() => null);
    const rawIds: unknown[] = Array.isArray(body?.machineIds) ? body.machineIds : [];
    const machineIds: string[] = Array.from(
      new Set(
        rawIds
          .filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))
          .map((id) => id.trim())
      )
    );
    const targetLine = typeof body?.targetLine === 'string' ? body.targetLine.trim().slice(0, 80) : '';
    const requestedZone = typeof body?.targetZone === 'string' ? body.targetZone.trim().slice(0, 80) : '';
    const remarks = typeof body?.remarks === 'string' ? body.remarks.trim().slice(0, 300) : '';
    const styleNo = typeof body?.styleNo === 'string' ? body.styleNo.trim().slice(0, 80) : '';
    const ocnNo = typeof body?.ocnNo === 'string' ? body.ocnNo.trim().slice(0, 80) : '';
    const rawProofImage = typeof body?.layoutProofImage === 'string' ? body.layoutProofImage.trim() : '';
    const layoutProofImage =
      rawProofImage && rawProofImage.startsWith('data:image/') && rawProofImage.length <= 2_500_000
        ? rawProofImage
        : '';
    const layoutProofName =
      typeof body?.layoutProofName === 'string' ? body.layoutProofName.trim().slice(0, 120) : '';
    const combinedRemarks = [
      remarks,
      styleNo ? `Style No: ${styleNo}` : '',
      ocnNo ? `OCN No: ${ocnNo}` : '',
    ]
      .filter(Boolean)
      .join(' • ')
      .slice(0, 360);

    if (machineIds.length === 0 || machineIds.length > 500) {
      return NextResponse.json({ error: 'Select between 1 and 500 machines to update.' }, { status: 400 });
    }
    if (!targetLine) {
      return NextResponse.json({ error: 'Destination line is required.' }, { status: 400 });
    }
    if (!remarks) {
      return NextResponse.json({ error: 'Remarks are required.' }, { status: 400 });
    }
    if (remarks === 'Layout Change' && !layoutProofImage) {
      return NextResponse.json(
        { error: 'A layout photo is required as proof when selecting Layout Change.' },
        { status: 400 }
      );
    }
    if (rawProofImage && !layoutProofImage) {
      return NextResponse.json(
        { error: 'Invalid or oversized layout proof image (max ~2 MB).' },
        { status: 400 }
      );
    }

    const actorAccount = await db.collection('users').findOne(
      { uid: db.sessionUser!.uid },
      { projection: { _id: 0, unit: 1, name: 1 } }
    );
    const actorName = db.sessionUser?.name || String(actorAccount?.name || 'Mechanic');
    const actorUnit = typeof actorAccount?.unit === 'string' ? actorAccount.unit.trim() : '';
    const isPlantWideActor = canManageOperations(role) || hasAllUnitsAccess(actorUnit);

    const machinesCol = db.collection<Machine>('machines');
    const targetMachines = await machinesCol.find({ id: { $in: machineIds } }).toArray();
    if (targetMachines.length === 0) {
      return NextResponse.json({ error: 'No matching machines found.' }, { status: 404 });
    }

    if (!isPlantWideActor) {
      const outsideUnit = targetMachines.find((machine) => !matchesUnit(machine.unit, actorUnit));
      if (outsideUnit) {
        throw new TenantError(
          `Cross-unit access denied: ${outsideUnit.id} belongs to ${outsideUnit.unit || 'another unit'}.`,
          403,
          'UNIT_FORBIDDEN'
        );
      }
    }

    const movedAt = new Date().toISOString();
    const machineOps: AnyBulkWriteOperation<Machine>[] = [];
    const assetLogs: Record<string, unknown>[] = [];
    const ticketSyncOps: Array<{
      updateMany: {
        filter: Record<string, unknown>;
        update: Record<string, unknown>;
      };
    }> = [];

    for (const rawMachine of targetMachines) {
      const machine = normalizeMachineLocation(rawMachine, db.tenant);
      const unitZones = getZonesForUnit(machine.unit, db.tenant);
      const zoneForLine =
        requestedZone ||
        unitZones.find((zone) => zone.defaultLines.some((line) => line.toLowerCase() === targetLine.toLowerCase()))?.id ||
        machine.zone ||
        unitZones[0]?.id ||
        '';
      const oldLine = machine.currentLine;

      const isBuffer = /buffer/i.test(targetLine);
      const isScrap = /scrap/i.test(targetLine);
      const nextStatus = isBuffer
        ? 'BUFFER'
        : isScrap
          ? 'SCRAP'
          : machine.status === 'BUFFER' || machine.status === 'SCRAP'
            ? 'ACTIVE'
            : machine.status;

      const nextDepartment: FactoryDepartment = /cutting/i.test(targetLine)
        ? 'Cutting Department'
        : /ironing|packing|inspection/i.test(targetLine)
          ? 'Finishing & Pressing'
          : isBuffer
            ? 'Maintenance Workshop'
            : isScrap
              ? 'Scrap Bay'
              : 'Sewing Floor';

      const normalized = normalizeMachineLocation(
        {
          ...machine,
          zone: zoneForLine,
          currentLine: targetLine as Machine['currentLine'],
          area: targetLine,
          location: targetLine,
        },
        db.tenant
      );

      const moveRecord = {
        fromLine: oldLine,
        toLine: normalized.currentLine,
        movedAt,
        movedBy: actorName,
        reason: combinedRemarks,
        ...(styleNo ? { styleNo } : {}),
        ...(ocnNo ? { ocnNo } : {}),
        ...(layoutProofImage ? { layoutProofImage, layoutProofName } : {}),
      };

      machineOps.push({
        updateOne: {
          filter: { id: machine.id },
          update: {
            $set: {
              zone: normalized.zone || zoneForLine,
              currentLine: normalized.currentLine,
              area: normalized.area || targetLine,
              location: normalized.location || targetLine,
              department: nextDepartment,
              status: nextStatus,
              previousLine: oldLine,
              lastMovedAt: movedAt,
              lastMovedBy: actorName,
              lastMovedReason: combinedRemarks,
              ...(layoutProofImage
                ? {
                    lastLayoutProofImage: layoutProofImage,
                    lastLayoutProofName: layoutProofName || 'layout-proof.jpg',
                  }
                : {}),
              updatedAt: movedAt,
              company: db.companyName,
              companySlug: db.tenant,
            },
            $push: {
              relocationHistory: { $each: [moveRecord], $position: 0 },
            },
          },
        },
      });

      assetLogs.push({
        id: `LOG-${randomUUID()}`,
        machineId: machine.id,
        machineName: machine.name || machine.model || machine.id,
        zone: normalized.zone || zoneForLine || '',
        line: normalized.currentLine,
        unit: machine.unit || actorUnit || 'UNIT - 1',
        previousStatus: machine.status,
        newStatus: nextStatus,
        action: 'ZONE_LINE_CHANGE',
        changedBy: actorName,
        changedAt: movedAt,
        company: db.companyName,
        companySlug: db.tenant,
        ...(styleNo ? { styleNo } : {}),
        ...(ocnNo ? { ocnNo } : {}),
        ...(layoutProofImage ? { layoutProofImage, layoutProofName } : {}),
        notes: `Bulk line change from ${oldLine} to ${normalized.currentLine} • Remarks: ${combinedRemarks}`,
      });

      ticketSyncOps.push({
        updateMany: {
          filter: {
            machineId: machine.id,
            status: { $nin: ['COMPLETED', 'REJECTED'] },
          },
          update: {
            $set: {
              line: normalized.currentLine,
              ...(normalized.zone ? { zone: normalized.zone } : {}),
            },
          },
        },
      });
    }

    if (machineOps.length > 0) {
      await machinesCol.bulkWrite(machineOps);
    }
    if (assetLogs.length > 0) {
      await db.collection('asset_logs').insertMany(assetLogs);
    }
    if (ticketSyncOps.length > 0) {
      await db.collection('repair_tickets').bulkWrite(ticketSyncOps);
    }

    return NextResponse.json({
      success: true,
      updatedCount: machineOps.length,
      targetLine,
      remarks: combinedRemarks,
      message: `${machineOps.length} machine(s) moved to ${targetLine} (${combinedRemarks}).`,
    });
  } catch (err: unknown) {
    if (err instanceof TenantError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    console.error('Bulk line change API error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to update machine lines.' },
      { status: 500 }
    );
  }
}
