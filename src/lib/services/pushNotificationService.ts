import 'server-only';

import jwt from 'jsonwebtoken';
import { normalizeRole } from '@/lib/constants/roles';
import type { TenantDb } from '@/lib/mongodb';

type FirebaseServiceAccount = {
  project_id?: string;
  client_email?: string;
  private_key?: string;
};

type PushPayload = {
  title: string;
  body: string;
  data: Record<string, string>;
};

let cachedAccessToken: { value: string; expiresAt: number } | null = null;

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

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
    signal: AbortSignal.timeout(12_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.access_token !== 'string') {
    throw new Error(`Firebase access token request failed (HTTP ${response.status}).`);
  }

  cachedAccessToken = {
    value: result.access_token,
    expiresAt: Date.now() + Number(result.expires_in || 3600) * 1000,
  };
  return cachedAccessToken.value;
}

export async function sendCompanyPushNotification(
  db: TenantDb,
  actorId: string | undefined,
  payload: PushPayload
): Promise<void> {
  const account = readServiceAccount();
  if (!account) {
    console.warn('Push notification skipped: Firebase service account is not configured.');
    return;
  }

  const users = await db.collection('users').find({}).project({ uid: 1, role: 1, status: 1 }).toArray();
  const recipients = new Set<string>();
  if (actorId) recipients.add(actorId);
  for (const user of users) {
    const role = normalizeRole(user.role);
    const isAdmin = ['ADMIN', 'ASSET_MANAGER', 'CEO', 'HEAD_MECHANIC_MANAGER', 'SENIOR_MECHANIC', 'SENIOR_ELECTRICIAN'].includes(role);
    if (isAdmin && String(user.status || 'ACTIVE').toUpperCase() === 'ACTIVE' && user.uid) {
      recipients.add(String(user.uid));
    }
  }
  if (!recipients.size) return;

  const devices = await db.rawCollection('push_devices')
    .find({ companySlug: db.tenant, userId: { $in: [...recipients] } })
    .project({ token: 1, userId: 1 })
    .limit(500)
    .toArray();
  const tokens = [...new Set(devices.map(device => String(device.token || '')).filter(Boolean))];
  if (!tokens.length) return;

  const accessToken = await getFirebaseAccessToken(account);
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id!)}/messages:send`;
  const results = await Promise.all(tokens.map(async token => {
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
      signal: AbortSignal.timeout(12_000),
    });
    const result = await response.json().catch(() => ({}));
    return { token, ok: response.ok, result };
  }));

  const invalidTokens = results
    .filter(result => !result.ok && JSON.stringify(result.result).includes('UNREGISTERED'))
    .map(result => result.token);
  if (invalidTokens.length) {
    await db.rawCollection('push_devices').deleteMany({ companySlug: db.tenant, token: { $in: invalidTokens } });
  }

  const delivered = results.filter(result => result.ok).length;
  if (delivered < results.length) {
    console.warn(`Push notification delivered to ${delivered}/${results.length} devices for ${payload.data.ticketId || 'maintenance event'}.`);
  }
}
