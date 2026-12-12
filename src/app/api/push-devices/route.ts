import { NextResponse } from 'next/server';
import { getDatabase, TenantError } from '@/lib/mongodb';

export async function POST(req: Request) {
  try {
    const db = await getDatabase(req);
    const body = await req.json();
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const platform = body.platform === 'ios' ? 'ios' : 'android';

    if (token.length < 40 || token.length > 8192) {
      return NextResponse.json({ error: 'A valid push token is required.' }, { status: 400 });
    }

    await db.rawCollection('push_devices').updateOne(
      { token },
      {
        $set: {
          token,
          userId: db.sessionUser!.uid,
          companySlug: db.tenant,
          platform,
          updatedAt: new Date().toISOString(),
        },
      },
      { upsert: true }
    );

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    if (error instanceof TenantError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('Could not save push device:', error);
    return NextResponse.json({ error: 'Could not register this device.' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const db = await getDatabase(req);
    const body = await req.json();
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (token) {
      await db.rawCollection('push_devices').deleteOne({ token, userId: db.sessionUser!.uid });
    }
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    if (error instanceof TenantError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('Could not remove push device:', error);
    return NextResponse.json({ error: 'Could not remove this device.' }, { status: 500 });
  }
}
