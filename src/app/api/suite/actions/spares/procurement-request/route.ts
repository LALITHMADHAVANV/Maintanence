import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { verifyHubServiceToken } from '@/lib/suite-bridge';

export async function POST(request: Request) {
  try {
    await verifyHubServiceToken(request.headers.get('authorization'), 'actions:spares:procure');
    const body = await request.json();
    const requestId = `PR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    return NextResponse.json(
      {
        ok: true,
        requestId,
        orderId: body.orderId,
        line: body.line,
        neededByDate: body.neededByDate,
        requiredSpares: body.requiredSpares,
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Spares procurement failed';
    const status = /token|scope|signature|Audience|RS256|JWT/i.test(msg) ? 401 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
