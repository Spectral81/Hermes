import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { serverError } from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';
import { authenticateWatch } from '@/lib/watch/device';

const FCM_TOKEN_FORMAT = /^[A-Za-z0-9_:.-]{40,512}$/;

/**
 * El reloj registra su token FCM (y, si la tiene, su posición) para recibir avisos.
 * Header: Authorization: Bearer <device_id>.<secret>
 * Body: { fcm_token, lat?, lng? }
 */
export async function POST(request: Request) {
  try {
    const limitedIp = enforceRateLimits([
      { rule: RATE_RULES.watchApiIp, identifier: getClientIp(request) },
    ]);
    if (limitedIp) return limitedIp;

    const auth = await authenticateWatch(request);
    if (auth instanceof NextResponse) return auth;

    const limitedDevice = enforceRateLimits([
      { rule: RATE_RULES.watchPushDevice, identifier: auth.device.id },
    ]);
    if (limitedDevice) return limitedDevice;

    let body: { fcm_token?: unknown; lat?: unknown; lng?: unknown } = {};
    try {
      body = (await request.json()) as typeof body;
    } catch {
      body = {};
    }

    const token = typeof body.fcm_token === 'string' ? body.fcm_token.trim() : '';
    if (!FCM_TOKEN_FORMAT.test(token)) {
      return NextResponse.json({ error: 'Token de notificaciones no válido.' }, { status: 400 });
    }

    const lat = typeof body.lat === 'number' ? body.lat : Number.NaN;
    const lng = typeof body.lng === 'number' ? body.lng : Number.NaN;
    const hasLocation =
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      Math.abs(lat) <= 90 &&
      Math.abs(lng) <= 180 &&
      !(lat === 0 && lng === 0);

    const admin = createAdminClient();
    const nowIso = new Date().toISOString();

    // Un token FCM pertenece a una sola instalación: si cambió de reloj, se libera del anterior.
    const { error: clearErr } = await admin
      .from('watch_devices')
      .update({ fcm_token: null, fcm_token_updated_at: null })
      .eq('fcm_token', token)
      .neq('id', auth.device.id);
    if (clearErr) throw new Error(clearErr.message);

    const update: Record<string, unknown> = { fcm_token: token, fcm_token_updated_at: nowIso };
    if (hasLocation) {
      update.lat = lat;
      update.lng = lng;
      update.location_updated_at = nowIso;
    }

    const { error } = await admin
      .from('watch_devices')
      .update(update)
      .eq('id', auth.device.id)
      .eq('status', 'active');
    if (error) throw new Error(error.message);

    return NextResponse.json({ ok: true });
  } catch (e) {
    return serverError('watch:push-token', e, 'No se pudo registrar las notificaciones del reloj.');
  }
}
