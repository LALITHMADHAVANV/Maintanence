import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { verifyHubServiceToken } from '@/lib/suite-bridge';

export async function POST(request: Request) {
  try {
    await verifyHubServiceToken(request.headers.get('authorization'), 'actions:ppm:schedule');
    const body = await request.json();
    const scheduleId = `PPM-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    return NextResponse.json(
      {
        ok: true,
        scheduleId,
        orderId: body.orderId,
        line: body.line,
        scheduledDate: body.scheduledDate,
        estimatedLoadHours: body.estimatedLoadHours,
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'PPM schedule failed';
    const status = /token|scope|signature|Audience|RS256|JWT/i.test(msg) ? 401 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
