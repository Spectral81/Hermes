import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { safeEqual } from '@/lib/security/crypto';
import { serverError } from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';
import { isUuid, sha256Hex, shortDisplayName } from '@/lib/watch/device';

/**
 * El reloj consulta si ya fue vinculado. Body: { pairing_id, secret }.
 * Al estar vinculado devuelve device_id; la credencial del reloj es `device_id.secret`.
 */
export async function POST(request: Request) {
  try {
    let body: { pairing_id?: unknown; secret?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
    }

    if (!isUuid(body.pairing_id) || typeof body.secret !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(body.secret)) {
      return NextResponse.json({ status: 'invalid' }, { status: 404 });
    }

    const limited = enforceRateLimits([
      { rule: RATE_RULES.watchPairPollIp, identifier: getClientIp(request) },
      { rule: RATE_RULES.watchPairPollId, identifier: body.pairing_id },
    ]);
    if (limited) return limited;

    const admin = createAdminClient();
    const { data: pairing, error } = await admin
      .from('watch_pairings')
      .select('id, status, secret_hash, expires_at, user_id, device_id')
      .eq('id', body.pairing_id)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!pairing || !safeEqual(sha256Hex(body.secret), pairing.secret_hash)) {
      return NextResponse.json({ status: 'invalid' }, { status: 404 });
    }

    if (pairing.status === 'linked' && pairing.device_id && pairing.user_id) {
      const { data: profile } = await admin
        .from('profiles')
        .select('nombre, apellidos')
        .eq('id', pairing.user_id)
        .maybeSingle();
      return NextResponse.json({
        status: 'linked',
        device_id: pairing.device_id,
        display_name: shortDisplayName(profile?.nombre, profile?.apellidos),
      });
    }

    const remaining = new Date(pairing.expires_at).getTime() - Date.now();
    if (remaining <= 0) return NextResponse.json({ status: 'expired' });
    return NextResponse.json({ status: 'pending', expires_in: Math.ceil(remaining / 1000) });
  } catch (e) {
    return serverError('watch:pair:status', e, 'No se pudo consultar la vinculación.');
  }
}
