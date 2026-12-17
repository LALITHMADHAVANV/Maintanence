import 'server-only';

import jwt from 'jsonwebtoken';
import type { Db, Document } from 'mongodb';
import { normalizeRole } from '@/lib/constants/roles';
import { hasAllUnitsAccess, isUserAdmin, matchesUnit } from '@/lib/constants/units';
import type { TenantDb } from '@/lib/mongodb';
import type { UserRole } from '@/types/cmms';
import { getCircuitBreaker } from '@/lib/infra/circuitBreaker';
import { reportServiceHealth, selectServiceEndpoint } from '@/lib/infra/serviceRegistry';

type FirebaseServiceAccount = {
  project_id?: string;
  client_email?: string;
  private_key?: string;
};

export type PushPayload = {
  title: string;
  body: string;
  data: Record<string, string>;
};

export type PushRecipientOptions = {
  roles?: UserRole[];
  userIds?: string[];
  userNames?: string[];
  unit?: string | null;
  excludeUserId?: string;
};

type PushDbHandle = TenantDb | { db: Db; companySlug: string };

const DEFAULT_LEADERSHIP_ROLES: UserRole[] = [
  'ADMIN',
  'ASSET_MANAGER',
  'CEO',
  'HEAD_MECHANIC_MANAGER',
  'SENIOR_MECHANIC',
  'SENIOR_ELECTRICIAN',
];

let cachedAccessToken: { value: string; expiresAt: number } | null = null;

function isTenantDb(handle: PushDbHandle): handle is TenantDb {
  return 'rawCollection' in handle && typeof handle.rawCollection === 'function';
}

function readServiceAccount(): FirebaseServiceAccount | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    const account = JSON.parse(raw) as FirebaseServiceAccount;
    if (!account.project_id || !account.client_email || !account.private_key) return null;
    account.private_key = account.private_key.replace(/\\n/g, '\n');
    return account;
  } catch {
    console.error('FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.');
    return null;
  }
}

async function getFirebaseAccessToken(account: FirebaseServiceAccount): Promise<string> {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) {
    return cachedAccessToken.value;
  }

  const issuedAt = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign({
    iss: account.client_email,
    sub: account.client_email,
    aud: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    iat: issuedAt,
    exp: issuedAt + 3600,
  }, account.private_key!, { algorithm: 'RS256' });

  const endpointBase = selectServiceEndpoint('firebase-oauth')?.url || 'https://oauth2.googleapis.com';
  const breaker = getCircuitBreaker('firebase-oauth', { failureThreshold: 3, resetTimeoutMs: 30_000, requestTimeoutMs: 12_000 });
  const startedAt = Date.now();
  const { response, result } = await breaker.execute(async (signal) => {
    const res = await fetch(`${endpointBase}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
      signal,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      reportServiceHealth('firebase-oauth', endpointBase, false, Date.now() - startedAt);
      throw new Error(`Firebase access token request failed (HTTP ${res.status}).`);
    }
    reportServiceHealth('firebase-oauth', endpointBase, true, Date.now() - startedAt);
    return { response: res, result: json };
  });
  if (!response.ok || typeof result.access_token !== 'string') {
    throw new Error(`Firebase access token request failed (HTTP ${response.status}).`);
  }

  cachedAccessToken = {
    value: result.access_token,
    expiresAt: Date.now() + Number(result.expires_in || 3600) * 1000,
  };
  return cachedAccessToken.value;
}

function userMatchesUnitScope(userUnit: unknown, role: UserRole, targetUnit?: string | null): boolean {
  if (!targetUnit || hasAllUnitsAccess(targetUnit) || isUserAdmin(role)) {
    return true;
  }
  const normalizedUserUnit = typeof userUnit === 'string' ? userUnit.trim() : '';
  if (!normalizedUserUnit || hasAllUnitsAccess(normalizedUserUnit)) {
    return true;
  }
  return matchesUnit(targetUnit, normalizedUserUnit);
}

export async function sendCompanyPushNotification(
  dbHandle: PushDbHandle,
  actorIdOrOptions: string | undefined | PushRecipientOptions,
  payload: PushPayload
): Promise<void> {
  const account = readServiceAccount();
  if (!account) {
    console.warn('Push notification skipped: Firebase service account is not configured.');
    return;
  }

  const options: PushRecipientOptions =
    typeof actorIdOrOptions === 'string' || actorIdOrOptions === undefined
      ? {
          roles: DEFAULT_LEADERSHIP_ROLES,
          userIds: actorIdOrOptions ? [actorIdOrOptions] : [],
        }
      : actorIdOrOptions;

  const companySlug = isTenantDb(dbHandle) ? dbHandle.tenant : dbHandle.companySlug;
  const usersCollection = isTenantDb(dbHandle)
    ? dbHandle.collection('users')
    : dbHandle.db.collection<Document>('users');
  const pushDevicesCollection = isTenantDb(dbHandle)
    ? dbHandle.rawCollection('push_devices')
    : dbHandle.db.collection<Document>('push_devices');

  const users = await usersCollection
    .find({})
    .project({ uid: 1, name: 1, role: 1, status: 1, unit: 1 })
    .toArray();

  const targetRoles = new Set<UserRole>(options.roles || []);
  const targetIds = new Set((options.userIds || []).map((id) => id.trim()).filter(Boolean));
  const targetNames = new Set((options.userNames || []).map((name) => name.trim().toLowerCase()).filter(Boolean));
  const recipients = new Set<string>(targetIds);

  for (const user of users) {
    const uid = user.uid ? String(user.uid).trim() : '';
    if (!uid || String(user.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') {
      continue;
    }

    const role = normalizeRole(user.role);
    const userName = typeof user.name === 'string' ? user.name.trim().toLowerCase() : '';
    const isDirectTarget = targetIds.has(uid) || (Boolean(userName) && targetNames.has(userName));
    const isRoleTarget = targetRoles.has(role) && userMatchesUnitScope(user.unit, role, options.unit);

    if (isDirectTarget || isRoleTarget) {
      recipients.add(uid);
    }
  }

  if (options.excludeUserId) {
    recipients.delete(options.excludeUserId);
  }
  if (!recipients.size) return;

  const devices = await pushDevicesCollection
    .find({ companySlug, userId: { $in: [...recipients] } })
    .project({ token: 1, userId: 1 })
    .limit(500)
    .toArray();
  const tokens = [...new Set(devices.map((device) => String(device.token || '')).filter(Boolean))];
  if (!tokens.length) return;

  const accessToken = await getFirebaseAccessToken(account);
  const fcmBase = selectServiceEndpoint('fcm-push')?.url || 'https://fcm.googleapis.com';
  const fcmBreaker = getCircuitBreaker('fcm-push', { failureThreshold: 5, resetTimeoutMs: 30_000, requestTimeoutMs: 12_000 });
  const endpoint = `${fcmBase}/v1/projects/${encodeURIComponent(account.project_id!)}/messages:send`;
  const results = await Promise.all(tokens.map(async (token) => {
    const startedAt = Date.now();
    try {
      return await fcmBreaker.execute(async (signal) => {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            message: {
              token,
              notification: { title: payload.title, body: payload.body },
              data: payload.data,
              android: { priority: 'high' },
            },
          }),
          signal,
        });
        const result = await response.json().catch(() => ({}));
        reportServiceHealth('fcm-push', fcmBase, response.ok || response.status < 500, Date.now() - startedAt);
        if (response.status >= 500) {
          throw new Error(`FCM upstream error HTTP ${response.status}`);
        }
        return { token, ok: response.ok, result };
      });
    } catch (error) {
      reportServiceHealth('fcm-push', fcmBase, false, Date.now() - startedAt);
      return { token, ok: false, result: { error: error instanceof Error ? error.message : 'FCM request failed' } };
    }
  }));

  const invalidTokens = results
    .filter((result) => !result.ok && JSON.stringify(result.result).includes('UNREGISTERED'))
    .map((result) => result.token);
  if (invalidTokens.length) {
    await pushDevicesCollection.deleteMany({ companySlug, token: { $in: invalidTokens } });
  }

  const delivered = results.filter((result) => result.ok).length;
  if (delivered < results.length) {
    console.warn(`Push notification delivered to ${delivered}/${results.length} devices for ${payload.data.ticketId || payload.data.requestId || 'maintenance event'}.`);
  }
}

const BREAKDOWN_ROLES: UserRole[] = [
  'ADMIN',
  'ASSET_MANAGER',
  'CEO',
  'HEAD_MECHANIC_MANAGER',
  'SENIOR_MECHANIC',
  'SENIOR_ELECTRICIAN',
  'MECHANIC',
  'ELECTRICIAN',
];

const ASSIGNMENT_SUPERVISOR_ROLES: UserRole[] = [
  'ADMIN',
  'ASSET_MANAGER',
  'HEAD_MECHANIC_MANAGER',
  'SENIOR_MECHANIC',
  'SENIOR_ELECTRICIAN',
];

export async function notifyBreakdownPush(
  dbHandle: PushDbHandle,
  params: {
    ticketId: string;
    machineId?: string | null;
    line?: string | null;
    unit?: string | null;
    urgency?: string | null;
    issue: string;
    assignedTo?: string | null;
    actorId?: string;
    sourceLabel?: string;
  }
): Promise<void> {
  const companySlug = isTenantDb(dbHandle) ? dbHandle.tenant : dbHandle.companySlug;
  const isCritical = String(params.urgency || '').toUpperCase() === 'CRITICAL';
  const titlePrefix = params.sourceLabel ? `${params.sourceLabel} breakdown` : 'breakdown';
  const assigneeNote = params.assignedTo ? ` — Assigned to ${params.assignedTo}` : '';

  await sendCompanyPushNotification(
    dbHandle,
    {
      roles: BREAKDOWN_ROLES,
      userNames: params.assignedTo ? [params.assignedTo] : [],
      unit: params.unit,
      excludeUserId: params.actorId,
    },
    {
      title: isCritical ? `Critical ${titlePrefix}` : `New ${titlePrefix} reported`,
      body: `${params.machineId || 'Machine'} (${params.line || 'Floor'}): ${params.issue}${assigneeNote}.`,
      data: {
        type: 'BREAKDOWN_REPORTED',
        ticketId: String(params.ticketId),
        machineId: String(params.machineId || ''),
        url: `/${companySlug}/dashboard/messages`,
      },
    }
  );
}

export async function notifyTicketAssignedPush(
  dbHandle: PushDbHandle,
  params: {
    ticketId: string;
    machineId?: string | null;
    line?: string | null;
    unit?: string | null;
    assigneeName?: string | null;
    assigneeId?: string | null;
    actorId?: string;
    serviceDueDate?: string;
  }
): Promise<void> {
  const companySlug = isTenantDb(dbHandle) ? dbHandle.tenant : dbHandle.companySlug;
  const isServiceTransfer = Boolean(params.serviceDueDate);
  const title = isServiceTransfer ? 'Service station repair assigned' : 'Repair ticket assigned';
  const body = isServiceTransfer
    ? `${params.machineId || 'Machine'} transferred to Service Station and assigned to ${params.assigneeName || 'Service Mechanic'} (due ${params.serviceDueDate}).`
    : `${params.machineId || 'Machine'} (${params.line || 'Floor'}) assigned to ${params.assigneeName || 'a technician'}.`;

  await sendCompanyPushNotification(
    dbHandle,
    {
      roles: ASSIGNMENT_SUPERVISOR_ROLES,
      userIds: params.assigneeId ? [params.assigneeId] : [],
      userNames: params.assigneeName ? [params.assigneeName] : [],
      unit: params.unit,
      excludeUserId: params.actorId,
    },
    {
      title,
      body,
      data: {
        type: 'TICKET_ASSIGNED',
        ticketId: String(params.ticketId),
        machineId: String(params.machineId || ''),
        url: `/${companySlug}/dashboard/calendar`,
      },
    }
  );
}

export async function notifyRequisitionPush(
  dbHandle: PushDbHandle,
  params: {
    requisitionId: string;
    status: string;
    partLabel: string;
    requestedBy?: string | null;
    unit?: string | null;
    actorId?: string;
    reviewedBy?: string | null;
  }
): Promise<void> {
  const companySlug = isTenantDb(dbHandle) ? dbHandle.tenant : dbHandle.companySlug;
  const status = String(params.status || '').toUpperCase();
  const requesterNames = params.requestedBy ? [params.requestedBy] : [];

  let roles: UserRole[] = [];
  let userNames: string[] = [];
  let title = 'Part requisition update';
  let body = `${params.partLabel} (${params.requisitionId})`;

  if (status === 'PENDING_CEO_APPROVAL') {
    roles = ['CEO', 'ADMIN', 'ASSET_MANAGER'];
    title = 'CEO approval required';
    body = `${params.partLabel} requested by ${params.requestedBy || 'Technician'} needs CEO approval.`;
  } else if (status === 'PENDING_MANAGER_APPROVAL') {
    roles = ['ADMIN', 'ASSET_MANAGER', 'HEAD_MECHANIC_MANAGER', 'SENIOR_MECHANIC', 'SENIOR_ELECTRICIAN'];
    title = 'Manager approval required';
    body = `${params.partLabel} requested by ${params.requestedBy || 'Technician'} needs urgent approval.`;
  } else if (status === 'PENDING_REVIEW') {
    roles = ['STORE_PERSON', 'ADMIN', 'ASSET_MANAGER', 'HEAD_MECHANIC_MANAGER'];
    title = 'New spare part indent';
    body = `${params.partLabel} submitted by ${params.requestedBy || 'Technician'} for store review.`;
  } else if (status === 'APPROVED_BY_CEO' || status === 'APPROVED_BY_MANAGER') {
    roles = ['STORE_PERSON', 'ADMIN', 'HEAD_MECHANIC_MANAGER'];
    userNames = requesterNames;
    title = 'Part requisition approved';
    body = `${params.partLabel} (${params.requisitionId}) was approved${params.reviewedBy ? ` by ${params.reviewedBy}` : ''}.`;
  } else if (status === 'REJECTED') {
    roles = ['ADMIN', 'HEAD_MECHANIC_MANAGER'];
    userNames = requesterNames;
    title = 'Part requisition rejected';
    body = `${params.partLabel} (${params.requisitionId}) was declined${params.reviewedBy ? ` by ${params.reviewedBy}` : ''}.`;
  } else if (status === 'ORDERED' || status === 'FULFILLED') {
    roles = ['ADMIN', 'HEAD_MECHANIC_MANAGER'];
    userNames = requesterNames;
    title = status === 'FULFILLED' ? 'Spare parts issued' : 'Spare parts ordered';
    body = `${params.partLabel} (${params.requisitionId}) marked ${status.toLowerCase()}.`;
  } else {
    return;
  }

  await sendCompanyPushNotification(
    dbHandle,
    {
      roles,
      userNames,
      unit: params.unit,
      excludeUserId: params.actorId,
    },
    {
      title,
      body,
      data: {
        type: 'REQUISITION_APPROVAL',
        requestId: String(params.requisitionId),
        status,
        url: `/${companySlug}/dashboard/messages`,
      },
    }
  );
}

export async function notifyUnitRelocationPush(
  dbHandle: PushDbHandle,
  params: {
    requestId: string;
    machineId: string;
    fromUnit: string;
    toUnit: string;
    status: 'PENDING' | 'APPROVED' | 'REJECTED';
    requestedBy?: string | null;
    reviewedBy?: string | null;
    actorId?: string;
  }
): Promise<void> {
  const companySlug = isTenantDb(dbHandle) ? dbHandle.tenant : dbHandle.companySlug;
  const isPending = params.status === 'PENDING';
  const title = isPending
    ? 'Unit relocation approval needed'
    : params.status === 'APPROVED'
      ? 'Unit relocation approved'
      : 'Unit relocation rejected';
  const body = isPending
    ? `${params.machineId} requested to move from ${params.fromUnit} to ${params.toUnit}.`
    : `${params.machineId} move (${params.fromUnit} → ${params.toUnit}) was ${params.status.toLowerCase()}${params.reviewedBy ? ` by ${params.reviewedBy}` : ''}.`;

  await sendCompanyPushNotification(
    dbHandle,
    {
      roles: ['ADMIN', 'HEAD_MECHANIC_MANAGER'],
      userNames: !isPending && params.requestedBy ? [params.requestedBy] : [],
      excludeUserId: params.actorId,
    },
    {
      title,
      body,
      data: {
        type: 'UNIT_RELOCATION_APPROVAL',
        requestId: String(params.requestId),
        machineId: String(params.machineId),
        status: params.status,
        url: `/${companySlug}/dashboard/relocation-requests`,
      },
    }
  );
}

export async function notifyPpmAssignedPush(
  dbHandle: PushDbHandle,
  params: {
    ppmId: string;
    machineId: string;
    task: string;
    frequency?: string | null;
    nextDue?: string | null;
    unit?: string | null;
    assignedTo?: string | null;
    actorId?: string;
  }
): Promise<void> {
  const companySlug = isTenantDb(dbHandle) ? dbHandle.tenant : dbHandle.companySlug;
  const assignee = params.assignedTo?.trim();
  const isElec = /elec|motor/i.test(params.task || '');
  const roles: UserRole[] = assignee
    ? []
    : isElec
      ? ['ELECTRICIAN', 'SENIOR_ELECTRICIAN', 'SERVICE_MECHANIC']
      : ['MECHANIC', 'SENIOR_MECHANIC', 'SERVICE_MECHANIC'];

  await sendCompanyPushNotification(
    dbHandle,
    {
      roles,
      userNames: assignee ? [assignee] : [],
      unit: params.unit,
      excludeUserId: params.actorId,
    },
    {
      title: assignee ? `PPM assigned: ${params.machineId}` : `PPM scheduled: ${params.machineId}`,
      body: `${params.task}${params.frequency ? ` (${params.frequency})` : ''} · Due ${params.nextDue || 'Scheduled'}. Open to start checklist.`,
      data: {
        type: 'PPM_SCHEDULED',
        ppmId: String(params.ppmId),
        machineId: String(params.machineId),
        url: `/${companySlug}/scan/${encodeURIComponent(params.machineId)}?tab=ppm&ppmId=${encodeURIComponent(params.ppmId)}`,
      },
    }
  );
}
