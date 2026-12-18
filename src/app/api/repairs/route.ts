import { after, NextResponse } from 'next/server';
import { getDatabase, TenantError } from '@/lib/mongodb';
import { RepairTicket } from '@/types/cmms';
import { sendTelegramAlert } from '@/lib/services/telegramService';
import { transferRepairToService } from '@/lib/services/serviceRepairService';
import { canFollowServiceRepairs } from '@/lib/serviceRepairs';
import { normalizeRole } from '@/lib/constants/roles';
import { notifyBreakdownPush, notifyTicketAssignedPush, sendCompanyPushNotification } from '@/lib/services/pushNotificationService';
import { formatMachineTypeLabel } from '@/lib/machineCatalog';

export async function GET(req: Request) {
  try {
    const db = await getDatabase(req);
    const specificId = new URL(req.url).searchParams.get('id')?.trim();
    if (specificId) {
      const ticket = await db
        .collection<RepairTicket>('repair_tickets')
        .findOne({ $or: [{ id: specificId }, { ticketId: specificId }] });
      if (!ticket) {
        return NextResponse.json({ success: false, error: 'Repair ticket not found' }, { status: 404 });
      }
      const { _id, ...cleanTicket } = ticket as unknown as Record<string, unknown>;
      void _id;
      return NextResponse.json({
        success: true,
        data: { ...cleanTicket, company: cleanTicket.company || db.companyName },
      });
    }
    const repairs = await db
      .collection<RepairTicket>('repair_tickets')
      .find({})
      .sort({ reportedAt: -1, _id: -1 })
      .toArray();
    const cleanRepairs = repairs.map(({ _id, ...r }: any) => ({
      ...r,
      company: r.company || db.companyName,
    }));
    return NextResponse.json({ success: true, data: cleanRepairs });
  } catch (err: unknown) {
    if (err instanceof TenantError) return NextResponse.json({ error: err.message }, { status: err.statusCode });
    console.error('Error fetching repairs from MongoDB:', err);
    return NextResponse.json({ success: false, error: 'Database error', data: [] }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const ticket: RepairTicket = await req.json();
    if (!ticket.id) {
      return NextResponse.json({ error: 'Repair Ticket ID is required' }, { status: 400 });
    }

    const db = await getDatabase(req);

    // 1. Authoritative Company Resolution:
    // Look up the machine in the database to guarantee the ticket is placed into the required company
    let machine: any = null;
    const authoritativeCompany = db.companyName;

    if (ticket.machineId) {
      machine = await db.rawCollection('machines').findOne({ id: ticket.machineId });
      if (!machine) return NextResponse.json({ error: 'Asset not found in your company.' }, { status: 404 });
    }

    (ticket as any).company = authoritativeCompany;
    (ticket as any).companySlug = db.tenant;
    if (machine?.unit && !ticket.unit) {
      ticket.unit = machine.unit;
    }

    // Save ticket with the authoritative company
    await db.rawCollection('repair_tickets').updateOne(
      { id: ticket.id },
      { $set: { ...ticket, company: authoritativeCompany } },
      { upsert: true }
    );

    // 2. Ensure machine status is updated to BREAKDOWN directly in machines collection
    if (ticket.machineId && ticket.status !== 'COMPLETED') {
      await db.rawCollection('machines').updateOne(
        { id: ticket.machineId },
        { $set: { status: 'BREAKDOWN', updatedAt: new Date().toISOString() } }
      );
    }

    // 3. Trigger Telegram notification for new breakdown tickets (routed by Unit with Attender)
    if (ticket.status === 'PENDING' || !ticket.resolvedAt) {
      const actorId = db.sessionUser?.uid;
      const machineObj = machine as Record<string, unknown> | null;
      const ticketObj = ticket as unknown as Record<string, unknown>;
      const pushUnit = ticket.unit || (typeof machineObj?.unit === 'string' ? machineObj.unit : 'UNIT - 1');
      const pushAttender = ticket.attendedBy || (typeof ticketObj.assignedTo === 'string' ? ticketObj.assignedTo : undefined);
      const pushLine = ticket.line || (typeof machineObj?.currentLine === 'string' ? machineObj.currentLine : 'Floor');


      const pushIssue = ticket.faultCategory || ticket.faultDetails || 'Breakdown reported';
      after(async () => {
        try {
          await notifyBreakdownPush(db, {
            ticketId: ticket.id,
            machineId: ticket.machineId,
            line: pushLine,
            unit: pushUnit,
            urgency: ticket.urgency,
            issue: pushIssue,
            assignedTo: pushAttender,
            actorId,
          });
        } catch (error) {
          console.warn('Error sending native push notification for new breakdown:', error);
        }
      });
      try {
        const targetUnit = ticket.unit || (machine as any)?.unit || 'UNIT - 1';
        const attender = ticket.attendedBy || (ticket as any).assignedTo || undefined;

        const tgRes = await sendTelegramAlert({
          companySlug: db.tenant,
          appUrl: new URL(req.url).origin,
          category: 'BREAKDOWN',
          ticketId: ticket.id,
          title: ticket.faultCategory || 'Machine Breakdown',
          unit: targetUnit,
          machineId: ticket.machineId,
          machineName: (machine as any)?.model || (machine as any)?.name || ticket.machineType || 'Sewing Machine',
          line: ticket.line || (machine as any)?.currentLine || 'Line 01',
          zone: (machine as any)?.zone || (machine as any)?.location || 'Sewing Floor',
          issue: ticket.faultDetails || ticket.faultCategory || 'Breakdown reported',
          severity: ticket.urgency === 'CRITICAL' ? 'CRITICAL' : 'HIGH',
          assignedTo: attender,
          timestamp: ticket.reportedAt || new Date(),
        });
        console.log(`[API Repairs] Breakdown alert dispatched for ${ticket.id}:`, tgRes);
      } catch (tgErr) {
        console.warn('Telegram dispatch error:', tgErr);
      }
    }

    return NextResponse.json({
      success: true,
      message: `Repair ticket ${ticket.id} saved under ${authoritativeCompany}`,
      company: authoritativeCompany,
    });
  } catch (err: unknown) {
    if (err instanceof TenantError) return NextResponse.json({ error: err.message }, { status: err.statusCode });
    console.error('Error saving repair ticket in MongoDB:', err);
    return NextResponse.json({ error: 'Failed to save repair ticket' }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const { id, updates } = await req.json();
    if (!id || !updates) {
      return NextResponse.json({ error: 'Repair Ticket ID and updates are required' }, { status: 400 });
    }

    const db = await getDatabase(req);

    // Look up existing ticket in raw collection to preserve authoritative company & machineId
    const existingTicket = await db.rawCollection('repair_tickets').findOne({
      $or: [{ id }, { ticketId: id }],
    });

    if (!updates.transferToService && updates.status === 'ASSIGNED' && typeof updates.attendedBy === 'string') {
      const matches = await db.rawCollection('users').find({ name: updates.attendedBy }).limit(2).toArray();
      if (matches.length === 1 && normalizeRole(matches[0].role) === 'SERVICE_MECHANIC') {
        updates.transferToService = true;
        updates.serviceMechanicId = matches[0].uid;
      }
    }
    if (updates.transferToService === true) {
      if (!existingTicket) throw new TenantError('Repair not found.', 404);
      const { serviceMechanic, machine, dueDate } = await transferRepairToService(db, existingTicket, updates);
      try {
        await sendTelegramAlert({
          companySlug: db.tenant, appUrl: new URL(req.url).origin, category: 'DISPATCH',
          ticketId: id, title: 'Machine transferred to service station', machineId: machine.id,
          machineName: machine.model, unit: machine.unit, line: 'Service Station', assignedTo: serviceMechanic.name,
          issue: `${existingTicket.faultDetails || existingTicket.faultCategory}. Repair due: ${dueDate}. Senior mechanic follow-up required.`,
        });
      } catch (error) { console.warn('Service transfer Telegram alert failed:', error); }
      const actorId = db.sessionUser?.uid;
      after(async () => {
        try {
          await notifyTicketAssignedPush(db, {
            ticketId: String(id),
            machineId: machine.id,
            unit: machine.unit,
            assigneeName: serviceMechanic.name,
            assigneeId: serviceMechanic.uid ? String(serviceMechanic.uid) : undefined,
            actorId,
            serviceDueDate: dueDate,
          });
        } catch (error) {
          console.warn('Error sending native push notification for service transfer:', error);
        }
      });
      return NextResponse.json({ success: true, message: 'Machine transferred to service station.', repairDueDate: dueDate });
    }

    if (updates.serviceFollowUpNote !== undefined) {
      if (!existingTicket?.serviceTransferredAt) throw new TenantError('Service repair not found.', 404);
      if (!canFollowServiceRepairs(db.sessionUser?.role)) throw new TenantError('Supervisor access required.', 403);
      if (typeof updates.serviceFollowUpNote !== 'string' || !updates.serviceFollowUpNote.trim() || updates.serviceFollowUpNote.length > 1000) throw new TenantError('Enter a follow-up note under 1,000 characters.', 400);
      await db.rawCollection('repair_tickets').updateOne({ _id: existingTicket._id }, { $set: {
        serviceFollowUpNote: updates.serviceFollowUpNote.trim(), serviceFollowedUpAt: new Date().toISOString(), serviceFollowedUpBy: db.sessionUser!.name,
      } });
      return NextResponse.json({ success: true });
    }
    // Service transfer fields are authored only by the checked transfer operation.
    for (const key of ['serviceMechanicId', 'serviceStation', 'serviceTransferredAt', 'repairDueDate', 'serviceHandoverNote', 'serviceFollowedUpAt', 'serviceFollowedUpBy']) delete updates[key];

    if (updates.storeIssuePart && typeof updates.storeIssuePart === 'object') {
      if (normalizeRole(db.sessionUser?.role) !== 'STORE_PERSON') {
        throw new TenantError('Only Store users can manually issue spare parts.', 403);
      }
      if (!existingTicket || !Array.isArray(existingTicket.partsUsed) || existingTicket.partsUsed.length === 0) {
        return NextResponse.json({ error: 'Repair spare request not found.' }, { status: 404 });
      }
      const payload = updates.storeIssuePart as {
        partId?: string;
        partIndex?: number;
        quantity?: number;
        returnType?: 'RETURNABLE' | 'SCRAP';
        oldPartReturned?: boolean;
        issuedBy?: string;
        receivedByPerson?: string;
        receiverEmpId?: string;
        storeRemarks?: string;
      };
      const targetIdx =
        typeof payload.partIndex === 'number' && payload.partIndex >= 0 && payload.partIndex < existingTicket.partsUsed.length
          ? payload.partIndex
          : existingTicket.partsUsed.findIndex((p: RepairTicket['partsUsed'][number]) => p.partId === payload.partId);
      if (targetIdx < 0) {
        return NextResponse.json({ error: 'Requested spare entry not found on repair ticket.' }, { status: 404 });
      }
      const issuedAt = new Date().toISOString();
      const issuedBy = payload.issuedBy?.trim() || db.sessionUser?.name || 'Store In-Charge';
      const nextPartsUsed = existingTicket.partsUsed.map((part: RepairTicket['partsUsed'][number], idx: number) =>
        idx === targetIdx
          ? {
              ...part,
              quantity: typeof payload.quantity === 'number' && payload.quantity > 0 ? payload.quantity : part.quantity,
              returnType: payload.returnType === 'RETURNABLE' || payload.returnType === 'SCRAP' ? payload.returnType : part.returnType,
              storeIssueStatus: 'ISSUED' as const,
              issuedAt,
              issuedBy,
              oldPartReturned: typeof payload.oldPartReturned === 'boolean' ? payload.oldPartReturned : part.oldPartReturned,
              receivedByPerson: payload.receivedByPerson?.trim() || part.receivedByPerson,
              receiverEmpId: payload.receiverEmpId?.trim() || part.receiverEmpId,
              storeRemarks: payload.storeRemarks?.trim() || part.storeRemarks,
            }
          : part
      );
      await db.rawCollection('repair_tickets').updateOne(
        { _id: existingTicket._id },
        { $set: { partsUsed: nextPartsUsed } }
      );
      return NextResponse.json({ success: true, partsUsed: nextPartsUsed });
    }

    if (updates.storeClassifyPart && typeof updates.storeClassifyPart === 'object') {
      if (normalizeRole(db.sessionUser?.role) !== 'STORE_PERSON') {
        throw new TenantError('Only Store users can update spare return type.', 403);
      }
      if (!existingTicket || !Array.isArray(existingTicket.partsUsed) || existingTicket.partsUsed.length === 0) {
        return NextResponse.json({ error: 'Repair spare request not found.' }, { status: 404 });
      }
      const payload = updates.storeClassifyPart as {
        partId?: string;
        partIndex?: number;
        returnType?: 'RETURNABLE' | 'SCRAP';
      };
      if (payload.returnType !== 'RETURNABLE' && payload.returnType !== 'SCRAP') {
        return NextResponse.json({ error: 'Return type must be RETURNABLE or SCRAP.' }, { status: 400 });
      }
      const targetIdx =
        typeof payload.partIndex === 'number' && payload.partIndex >= 0 && payload.partIndex < existingTicket.partsUsed.length
          ? payload.partIndex
          : existingTicket.partsUsed.findIndex((p: RepairTicket['partsUsed'][number]) => p.partId === payload.partId);
      if (targetIdx < 0) {
        return NextResponse.json({ error: 'Requested spare entry not found on repair ticket.' }, { status: 404 });
      }
      const nextPartsUsed = existingTicket.partsUsed.map((part: RepairTicket['partsUsed'][number], idx: number) =>
        idx === targetIdx ? { ...part, returnType: payload.returnType } : part
      );
      await db.rawCollection('repair_tickets').updateOne(
        { _id: existingTicket._id },
        { $set: { partsUsed: nextPartsUsed } }
      );
      return NextResponse.json({ success: true, partsUsed: nextPartsUsed });
    }

    if (Array.isArray(updates.partsUsed) && updates.partsUsed.length) {
      if (!existingTicket?.machineId) {
        return NextResponse.json({ error: 'A saved repair with a machine is required to record spares.' }, { status: 409 });
      }
      const actor = db.sessionUser!;
      const recordedAt = new Date().toISOString();
      updates.partsUsed = updates.partsUsed.map((part: RepairTicket['partsUsed'][number]) => {
        const prior = existingTicket.partsUsed?.find((p: RepairTicket['partsUsed'][number]) => p.partId === part.partId);
        return {
          ...part,
          usedByName: prior ? prior.usedByName || existingTicket.attendedBy || 'Unknown mechanic' : actor.name || actor.email,
          usedById: prior ? prior.usedById : actor.uid,
          usedAt: prior?.usedAt || (prior && existingTicket.startedAt) || recordedAt,
          returnType: part.returnType || prior?.returnType,
          storeIssueStatus: prior?.storeIssueStatus || part.storeIssueStatus || 'PENDING_ISSUE',
          issuedAt: prior?.issuedAt || part.issuedAt,
          issuedBy: prior?.issuedBy || part.issuedBy,
          oldPartReturned: prior?.oldPartReturned ?? part.oldPartReturned,
          receivedByPerson: prior?.receivedByPerson || part.receivedByPerson,
          receiverEmpId: prior?.receiverEmpId || part.receiverEmpId,
          storeRemarks: prior?.storeRemarks || part.storeRemarks,
        };
      });
    }
    const ticketCompany = existingTicket?.company || updates.company || db.companyName;
    const isTexplus = (ticketCompany || '').toLowerCase().includes('texplus');
    const authoritativeCompany = isTexplus ? 'Texplus' : db.companyName;

    await db.rawCollection('repair_tickets').updateOne(
      { $or: [{ id }, { ticketId: id }] },
      { $set: { ...updates, company: existingTicket?.company || authoritativeCompany, companySlug: db.tenant } },
      { upsert: true }
    );

    const machineId = existingTicket?.machineId || updates.machineId;

    if ((updates.attendedBy || updates.assignedTo) && updates.status !== 'IN_PROGRESS' && updates.status !== 'COMPLETED' && updates.status !== 'REJECTED') {
      const assignedTo = updates.attendedBy || updates.assignedTo;
      if (assignedTo !== (existingTicket?.attendedBy || existingTicket?.assignedTo)) {
        const actorId = db.sessionUser?.uid;
        const pushUnit = existingTicket?.unit || updates.unit;
        const pushLine = existingTicket?.line || updates.line || 'Floor';
        after(async () => {
          try {
            await notifyTicketAssignedPush(db, {
              ticketId: String(id),
              machineId,
              line: pushLine,
              unit: pushUnit,
              assigneeName: assignedTo,
              actorId,
            });
          } catch (error) {
            console.warn('Error sending native push notification for ticket assignment:', error);
          }
        });
        try {
          await sendTelegramAlert({
            companySlug: db.tenant, appUrl: new URL(req.url).origin,
            category: 'DISPATCH', ticketId: id, title: 'Mechanic assigned',
            assignedTo, unit: existingTicket?.unit || updates.unit || 'UNIT - 1',
            machineId, line: existingTicket?.line || updates.line,
            issue: existingTicket?.faultDetails || existingTicket?.faultCategory,
          });
        } catch (error) {
          console.warn('Telegram assignment dispatch error:', error);
        }
      }
    }

    // 1. If technician starts work (status = IN_PROGRESS or startedAt is set), dispatch STARTED notification
    if (updates.status === 'IN_PROGRESS' || (updates.startedAt && updates.status !== 'COMPLETED')) {
      try {
        const ticket = existingTicket || await db.rawCollection('repair_tickets').findOne({ $or: [{ id }, { ticketId: id }] });
        const machine = machineId ? await db.rawCollection('machines').findOne({ id: machineId }) : null;
        const targetUnit = ticket?.unit || (machine as any)?.unit || 'UNIT - 1';
        const attender = updates.attendedBy || ticket?.attendedBy || 'Technician';

        const tgRes = await sendTelegramAlert({
          companySlug: db.tenant,
          category: 'STARTED',
          appUrl: new URL(req.url).origin,
          ticketId: id,
          title: 'Technician Started Work',
          unit: targetUnit,
          machineId: machineId || 'N/A',
          machineName: (machine as any)?.model || (machine as any)?.name || ticket?.machineType || 'Machine',
          line: ticket?.line || (machine as any)?.currentLine || 'Line 01',
          zone: (machine as any)?.zone || (machine as any)?.location || 'Sewing Floor',
          issue: ticket?.faultDetails || ticket?.faultCategory || 'Breakdown repair commenced',
          severity: 'HIGH',
          assignedTo: attender,
          timestamp: updates.startedAt || new Date(),
        });
        console.log(`[API Repairs] Started alert dispatched for ${id}:`, tgRes);
      } catch (err) {
        console.warn('Error sending Telegram started alert:', err);
      }
    }

    // 2. If ticket is marked COMPLETED, restore machine to ACTIVE and dispatch resolved alert
    if (updates.status === 'COMPLETED' && existingTicket?.status !== 'COMPLETED') {
      try {
        if (machineId) {
          await db.rawCollection('machines').updateOne(
            { id: machineId },
            { $set: { status: 'ACTIVE', updatedAt: new Date().toISOString() } }
          );
        }
        const ticket = existingTicket || await db.rawCollection('repair_tickets').findOne({ $or: [{ id }, { ticketId: id }] });
        const machine = machineId ? await db.rawCollection('machines').findOne({ id: machineId }) : null;
        const targetUnit = ticket?.unit || (machine as any)?.unit || 'UNIT - 1';
        const completedBy = updates.attendedBy || ticket?.attendedBy || 'Technician';

        // Calculate time spent between startedAt and completedAt/now
        const completedDate = updates.completedAt || updates.resolvedAt
          ? new Date(updates.completedAt || updates.resolvedAt)
          : new Date();

        let timeSpentMins: number | undefined = updates.timeSpentMinutes;
        let startedTimeStr: string | undefined;

        const startIso = ticket?.startedAt || updates.startedAt;
        if (startIso) {
          const startDate = new Date(startIso);
          if (!isNaN(startDate.getTime())) {
            const diffMs = completedDate.getTime() - startDate.getTime();
            if (timeSpentMins === undefined) {
              timeSpentMins = Math.max(1, Math.round(diffMs / 60000));
            }
            startedTimeStr = startDate.toLocaleTimeString('en-IN', {
              timeZone: 'Asia/Kolkata',
              hour: '2-digit',
              minute: '2-digit',
              hour12: true,
            });
          }
        }

        // Fallback to downtimeMinutes if startedAt was not recorded
        if (timeSpentMins === undefined && updates.downtimeMinutes) {
          timeSpentMins = updates.downtimeMinutes;
        }

        const tgRes = await sendTelegramAlert({
          companySlug: db.tenant,
          category: 'RESOLVED',
          ticketId: id,
          title: 'Breakdown Resolved & Restored',
          unit: targetUnit,
          machineId: machineId || 'N/A',
          machineName: (machine as any)?.model || (machine as any)?.name || ticket?.machineType || 'Machine',
          line: ticket?.line || (machine as any)?.currentLine || 'Line 01',
          zone: (machine as any)?.zone || (machine as any)?.location || 'Sewing Floor',
          actionTaken: updates.actionTaken || 'Repair verified and completed',
          downtimeMinutes: updates.downtimeMinutes || ticket?.downtimeMinutes || timeSpentMins || 0,
          timeSpentMinutes: timeSpentMins,
          startedAtTime: startedTimeStr,
          timestamp: completedDate,
          severity: 'LOW',
          assignedTo: completedBy,
        });
        console.log(`[API Repairs] Resolved alert dispatched for ${id}:`, tgRes);
      } catch (err) {
        console.warn('Error sending Telegram resolution alert:', err);
      }

      const actor = db.sessionUser;
      const pushTicket = existingTicket;
      after(async () => {
        try {
          const ticket = pushTicket || await db.rawCollection('repair_tickets').findOne({ $or: [{ id }, { ticketId: id }] });
          const resolvedMachineId = String(ticket?.machineId || machineId || '').trim();
          const machine = resolvedMachineId
            ? await db.rawCollection('machines').findOne({ id: resolvedMachineId })
            : null;
          const resolvedUnit = String(ticket?.unit || (machine as Record<string, unknown> | null)?.unit || '').trim();
          const resolvedMachineType = formatMachineTypeLabel(
            typeof (machine as Record<string, unknown> | null)?.type === 'string'
              ? String((machine as Record<string, unknown>).type)
              : undefined,
            (typeof (machine as Record<string, unknown> | null)?.typeName === 'string'
              ? String((machine as Record<string, unknown>).typeName)
              : '') || ticket?.machineType
          );

          const resolvedParams = new URLSearchParams({ ticketId: String(id) });
          if (resolvedMachineId) resolvedParams.set('machineId', resolvedMachineId);
          if (resolvedUnit) resolvedParams.set('unit', resolvedUnit);
          if (resolvedMachineType) resolvedParams.set('machineType', resolvedMachineType);

          await sendCompanyPushNotification(db, actor?.uid, {
            title: 'Repair work completed',
            body: `${resolvedMachineId || 'Machine'} repair ${id} was completed by ${updates.attendedBy || actor?.name || 'a mechanic'}.`,
            data: {
              type: 'REPAIR_COMPLETED',
              ticketId: String(id),
              machineId: resolvedMachineId,
              unit: resolvedUnit,
              machineType: resolvedMachineType,
              url: `/${db.tenant}/resolved-machine?${resolvedParams.toString()}`,
            },
          });
        } catch (error) {
          console.warn('Error sending native push notification for completed repair:', error);
        }
      });
    }

    // 3. If ticket is marked REJECTED, restore machine to ACTIVE and dispatch rejection alert
    if (updates.status === 'REJECTED') {
      try {
        if (machineId) {
          await db.rawCollection('machines').updateOne(
            { id: machineId },
            { $set: { status: 'ACTIVE', updatedAt: new Date().toISOString() } }
          );
        }
        const ticket = existingTicket || await db.rawCollection('repair_tickets').findOne({ $or: [{ id }, { ticketId: id }] });
        const machine = machineId ? await db.rawCollection('machines').findOne({ id: machineId }) : null;
        const targetUnit = ticket?.unit || (machine as any)?.unit || 'UNIT - 1';
        const rejectedBy = updates.attendedBy || updates.rejectedBy || ticket?.attendedBy || 'Supervisor';
        const reason = updates.actionTaken || updates.rejectionReason || ticket?.actionTaken || 'False alarm / operator cleared';

        const tgRes = await sendTelegramAlert({
          companySlug: db.tenant,
          category: 'REJECTED',
          ticketId: id,
          title: 'Issue Rejected / Cancelled',
          unit: targetUnit,
          machineId: machineId || 'N/A',
          machineName: (machine as any)?.model || (machine as any)?.name || ticket?.machineType || 'Machine',
          line: ticket?.line || (machine as any)?.currentLine || 'Line 01',
          zone: (machine as any)?.zone || (machine as any)?.location || 'Sewing Floor',
          actionTaken: reason,
          severity: 'WARNING',
          assignedTo: rejectedBy,
          timestamp: new Date(),
        });
        console.log(`[API Repairs] Rejected alert dispatched for ${id}:`, tgRes);
      } catch (err) {
        console.warn('Error sending Telegram rejection alert:', err);
      }
    }

    return NextResponse.json({ success: true, message: `Repair ticket ${id} updated` });
  } catch (err: unknown) {
    if (err instanceof TenantError) return NextResponse.json({ error: err.message }, { status: err.statusCode });
    console.error('Error updating repair ticket in MongoDB:', err);
    return NextResponse.json({ error: 'Failed to update repair ticket' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const all = searchParams.get('all') === 'true';

    const db = await getDatabase(req);

    if (all) {
      const isTexplus = db.tenant === 'texplus';
      const companyFilter = isTexplus
        ? { company: { $regex: /^texplus/i } }
        : { company: { $not: { $regex: /^texplus/i } } };
      const result = await db.rawCollection('repair_tickets').deleteMany(companyFilter);
      return NextResponse.json({
        success: true,
        message: `Deleted ${result.deletedCount} repair tickets`,
        deletedCount: result.deletedCount,
      });
    }

    if (!id) {
      return NextResponse.json({ error: 'Ticket ID or all=true query parameter is required' }, { status: 400 });
    }

    await db.rawCollection('repair_tickets').deleteOne({ id });
    return NextResponse.json({ success: true, message: `Repair ticket ${id} deleted` });
  } catch (err: unknown) {
    if (err instanceof TenantError) return NextResponse.json({ error: err.message }, { status: err.statusCode });
    console.error('Error deleting repair ticket in MongoDB:', err);
    return NextResponse.json({ error: 'Failed to delete repair ticket' }, { status: 500 });
  }
}
