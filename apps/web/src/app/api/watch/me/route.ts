import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { serverError } from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';
import {
  SOS_COOLDOWN_MS,
  authenticateWatch,
  logWatchAction,
  shortDisplayName,
} from '@/lib/watch/device';

/** Estado del reloj: valida la credencial y devuelve nombre y tiempo de espera restante. */
export async function GET(request: Request) {
  try {
    const limited = enforceRateLimits([
      { rule: RATE_RULES.watchApiIp, identifier: getClientIp(request) },
    ]);
    if (limited) return limited;

    const auth = await authenticateWatch(request);
    if (auth instanceof NextResponse) return auth;

    const last = auth.device.last_sos_at ? new Date(auth.device.last_sos_at).getTime() : 0;
    const cooldownRemainingMs = Math.max(0, SOS_COOLDOWN_MS - (Date.now() - last));

    return NextResponse.json({
      linked: true,
      display_name: shortDisplayName(auth.profile.nombre, auth.profile.apellidos),
      cooldown_remaining_ms: cooldownRemainingMs,
      cooldown_ms: SOS_COOLDOWN_MS,
    });
  } catch (e) {
    return serverError('watch:me', e, 'No se pudo consultar el estado del reloj.');
  }
}

/** El propio reloj se desvincula (pantalla de opciones). */
export async function DELETE(request: Request) {
  try {
    const limited = enforceRateLimits([
      { rule: RATE_RULES.watchApiIp, identifier: getClientIp(request) },
    ]);
    if (limited) return limited;

    const auth = await authenticateWatch(request);
    if (auth instanceof NextResponse) return auth;

    const admin = createAdminClient();
    const { error } = await admin
      .from('watch_devices')
      .update({
        status: 'revoked',
        revoked_at: new Date().toISOString(),
        revoked_by: auth.device.user_id,
      })
      .eq('id', auth.device.id)
      .eq('status', 'active');
    if (error) throw new Error(error.message);

    await logWatchAction(auth.device.user_id, auth.device.id, 'unlinked', { by_device: true });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return serverError('watch:me:delete', e, 'No se pudo desvincular el reloj.');
  }
}
