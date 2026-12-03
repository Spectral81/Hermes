import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getRequestUser } from '@/lib/supabase/request-auth';
import { getProfileRole, serverError, unauthorized, forbidden } from '@/lib/security/http';
import {
  RATE_RULES,
  consumeRateLimit,
  enforceRateLimits,
  getClientIp,
  isRateLimited,
  tooManyRequests,
} from '@/lib/security/rate-limit';
import { sanitizeText } from '@/lib/security/validation';
import {
  MAX_WATCHES_PER_USER,
  TOKEN_TTL_MS,
  logWatchAction,
  normalizePairingCode,
} from '@/lib/watch/device';

const INVALID_CODE = { error: 'Código inválido o expirado.', code: 'invalid_code' };

/**
 * El usuario (sesión web o móvil) escribe el código que muestra el reloj.
 * Body: { code, label? }
 */
export async function POST(request: Request) {
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const blocked = isRateLimited(RATE_RULES.watchPairConfirmFailUser, user.id);
    if (!blocked.allowed) return tooManyRequests(blocked.retryAfterSeconds);

    const limited = enforceRateLimits([
      { rule: RATE_RULES.watchPairConfirmUser, identifier: user.id },
      { rule: RATE_RULES.watchPairConfirmIp, identifier: getClientIp(request) },
    ]);
    if (limited) return limited;

    const role = await getProfileRole(user.id);
    if (!role) return forbidden('Tu cuenta no está activa.');

    let body: { code?: unknown; label?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
    }

    const code = normalizePairingCode(body.code);
    if (!code) {
      consumeRateLimit(RATE_RULES.watchPairConfirmFailUser, user.id);
      return NextResponse.json(INVALID_CODE, { status: 400 });
    }

    const admin = createAdminClient();
    const nowIso = new Date().toISOString();

    const { data: pairing, error: findErr } = await admin
      .from('watch_pairings')
      .select('id, install_id, secret_hash, model, expires_at')
      .eq('code', code)
      .eq('status', 'pending')
      .gt('expires_at', nowIso)
      .maybeSingle();
    if (findErr) throw new Error(findErr.message);

    if (!pairing) {
      consumeRateLimit(RATE_RULES.watchPairConfirmFailUser, user.id);
      await logWatchAction(user.id, null, 'pair_failed', { reason: 'invalid_code' });
      return NextResponse.json(INVALID_CODE, { status: 404 });
    }

    const { data: activeSameInstall } = await admin
      .from('watch_devices')
      .select('id, user_id')
      .eq('install_id', pairing.install_id)
      .eq('status', 'active')
      .maybeSingle();

    if (activeSameInstall && activeSameInstall.user_id !== user.id) {
      await logWatchAction(user.id, null, 'pair_failed', { reason: 'install_in_use' });
      return NextResponse.json(
        { error: 'Este reloj no está disponible para vincularse.', code: 'device_unavailable' },
        { status: 409 },
      );
    }

    const { data: userDevices } = await admin
      .from('watch_devices')
      .select('id, install_id')
      .eq('user_id', user.id)
      .eq('status', 'active');
    const others = (userDevices ?? []).filter((d) => d.install_id !== pairing.install_id);
    if (others.length >= MAX_WATCHES_PER_USER) {
      return NextResponse.json(
        {
          error: `Ya tienes ${MAX_WATCHES_PER_USER} relojes vinculados. Desvincula uno para continuar.`,
          code: 'limit_reached',
        },
        { status: 409 },
      );
    }

    // Reclamo atómico del código: evita que dos usuarios confirmen el mismo reloj.
    const { data: claimed, error: claimErr } = await admin
      .from('watch_pairings')
      .update({ status: 'linked', user_id: user.id })
      .eq('id', pairing.id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();
    if (claimErr) throw new Error(claimErr.message);
    if (!claimed) return NextResponse.json(INVALID_CODE, { status: 404 });

    if (activeSameInstall) {
      await admin
        .from('watch_devices')
        .update({ status: 'revoked', revoked_at: nowIso, revoked_by: user.id })
        .eq('id', activeSameInstall.id);
    }

    const rawLabel = typeof body.label === 'string' ? sanitizeText(body.label).slice(0, 60) : '';
    const label = rawLabel || (pairing.model ? `Reloj ${pairing.model}`.slice(0, 60) : 'Reloj HERMES');

    const { data: device, error: insErr } = await admin
      .from('watch_devices')
      .insert({
        user_id: user.id,
        install_id: pairing.install_id,
        model: pairing.model,
        label,
        token_hash: pairing.secret_hash,
        token_expires_at: new Date(Date.now() + TOKEN_TTL_MS).toISOString(),
      })
      .select('id, label, model, linked_at')
      .single();

    if (insErr) {
      await admin.from('watch_pairings').update({ status: 'pending', user_id: null }).eq('id', pairing.id);
      throw new Error(insErr.message);
    }

    await admin.from('watch_pairings').update({ device_id: device.id }).eq('id', pairing.id);
    await logWatchAction(user.id, device.id, 'paired', { model: pairing.model });

    return NextResponse.json(device, { status: 201 });
  } catch (e) {
    return serverError('watch:pair:confirm', e, 'No se pudo vincular el reloj.');
  }
}
