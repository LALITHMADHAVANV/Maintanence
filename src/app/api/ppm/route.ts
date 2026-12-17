import { NextResponse } from 'next/server';
import { getDatabase, TenantError } from '@/lib/mongodb';
import { Machine, PPMSchedule } from '@/types/cmms';
import { canManageOperations, isTechnicalRole } from '@/lib/constants/roles';
import { hasAllUnitsAccess } from '@/lib/constants/units';
import { notifyPpmAssignedPush } from '@/lib/services/pushNotificationService';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(req: Request) {
  try {
    const db = await getDatabase(req);
    const ppm = await db.collection<PPMSchedule>('ppm_schedules').find({}).toArray();
    const cleanPpm = ppm.map((p) => {
      const { _id, ...schedule } = p as PPMSchedule & { _id?: unknown; company?: string };
      void _id;
      return {
        ...schedule,
        company: (p as PPMSchedule & { company?: string }).company || db.companyName,
        companySlug: db.tenant,
      };
    });
    return NextResponse.json({ success: true, data: cleanPpm });
  } catch (err: unknown) {
    if (err instanceof TenantError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    console.error('Error fetching PPM schedules from MongoDB:', err);
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : 'Database error', data: [] }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const db = await getDatabase(req);
    if (!canManageOperations(db.sessionUser?.role)) {
      throw new TenantError('Head Mechanic Manager or administrator access required.', 403);
    }

    const body = await req.json();
    const items: PPMSchedule[] = Array.isArray(body) ? body : [body];
    if (items.length === 0) {
      return NextResponse.json({ error: 'Select at least one machine' }, { status: 400 });
    }
    if (items.length > 500) {
      return NextResponse.json({ error: 'Bulk PPM scheduling is limited to 500 machines at a time' }, { status: 400 });
    }
    if (items.some((item) => !item.id || !item.machineId || !item.task || !item.nextDue)) {
      return NextResponse.json({ error: 'Each PPM schedule requires an ID, machine ID, task, and due date' }, { status: 400 });
    }

    const machineIds = [...new Set(items.map((item) => item.machineId).filter(Boolean))];
    const machines = await db
      .collection<Machine>('machines')
      .find({ id: { $in: machineIds } }, { projection: { id: 1, unit: 1 } })
      .toArray();
    const machineUnitById = new Map(
      machines.map((machine) => [machine.id.toLowerCase(), machine.unit])
    );

    const prepared = items.map((item) => {
      const assignedTo = typeof item.assignedTo === 'string' ? item.assignedTo.trim() : '';
      const machineUnit = machineUnitById.get(item.machineId.toLowerCase());
      const resolvedUnit = !item.unit || hasAllUnitsAccess(item.unit)
        ? machineUnit || item.unit
        : item.unit;
      const doc: Record<string, unknown> = {
        ...item,
        unit: resolvedUnit,
        company: db.companyName,
        companySlug: db.tenant,
      };
      if (assignedTo) {
        doc.assignedTo = assignedTo;
      } else {
        delete doc.assignedTo;
      }
      return { doc, shouldUnsetAssignedTo: !assignedTo };
    });

    if (prepared.length > 1) {
      await db.collection('ppm_schedules').bulkWrite(
        prepared.map(({ doc, shouldUnsetAssignedTo }) => ({
          updateOne: {
            filter: { id: doc.id as string },
            update: {
              $set: doc,
              ...(shouldUnsetAssignedTo ? { $unset: { assignedTo: '' } } : {}),
            },
            upsert: true,
          },
        }))
      );
      const assignedFirst = prepared.find(({ doc }) => typeof doc.assignedTo === 'string' && doc.assignedTo.trim());
      if (assignedFirst) {
        const firstDoc = assignedFirst.doc;
        void notifyPpmAssignedPush(db, {
          ppmId: String(firstDoc.id),
          machineId: String(firstDoc.machineId),
          task: String(firstDoc.task),
          frequency: typeof firstDoc.frequency === 'string' ? firstDoc.frequency : null,
          nextDue: typeof firstDoc.nextDue === 'string' ? firstDoc.nextDue : null,
          unit: typeof firstDoc.unit === 'string' ? firstDoc.unit : null,
          assignedTo: String(firstDoc.assignedTo),
          actorId: db.sessionUser?.uid,
        }).catch((err) => console.warn('Bulk PPM push notification failed:', err));
      }
      return NextResponse.json({
        success: true,
        count: prepared.length,
        message: `${prepared.length} PPM schedules saved in ${db.companyName}`,
      });
    }

    const { doc: item, shouldUnsetAssignedTo } = prepared[0];
    await db.collection('ppm_schedules').updateOne(
      { id: item.id as string },
      {
        $set: item,
        ...(shouldUnsetAssignedTo ? { $unset: { assignedTo: '' } } : {}),
      },
      { upsert: true }
    );

    void notifyPpmAssignedPush(db, {
      ppmId: String(item.id),
      machineId: String(item.machineId),
      task: String(item.task),
      frequency: typeof item.frequency === 'string' ? item.frequency : null,
      nextDue: typeof item.nextDue === 'string' ? item.nextDue : null,
      unit: typeof item.unit === 'string' ? item.unit : null,
      assignedTo: typeof item.assignedTo === 'string' ? item.assignedTo : null,
      actorId: db.sessionUser?.uid,
    }).catch((err) => console.warn('PPM push notification failed:', err));

    return NextResponse.json({ success: true, message: `PPM schedule ${item.id} saved in ${db.companyName}` });
  } catch (err: unknown) {
    if (err instanceof TenantError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    console.error('Error saving PPM schedule in MongoDB:', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Failed to save PPM schedule' }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const { id, updates } = await req.json();
    if (!id || !updates) {
      return NextResponse.json({ error: 'PPM Schedule ID and updates are required' }, { status: 400 });
    }

    const db = await getDatabase(req);
    if (!isTechnicalRole(db.sessionUser?.role) && !canManageOperations(db.sessionUser?.role)) {
      throw new TenantError('Technician or operations manager access required.', 403);
    }
    const safeUpdates = { ...updates };
    delete safeUpdates._id;
    await db.collection('ppm_schedules').updateOne(
      { id },
      { $set: { ...safeUpdates, company: db.companyName, companySlug: db.tenant } },
      { upsert: true }
    );

    return NextResponse.json({ success: true, message: `PPM schedule ${id} updated in ${db.companyName}` });
  } catch (err: unknown) {
    if (err instanceof TenantError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    console.error('Error updating PPM schedule in MongoDB:', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Failed to update PPM schedule' }, { status: 500 });
  }
}
