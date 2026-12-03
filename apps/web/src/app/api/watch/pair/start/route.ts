import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { serverError } from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';
import {
  PAIRING_TTL_MS,
  generatePairingCode,
  isHexHash,
  isInstallId,
} from '@/lib/watch/device';

/**
 * El reloj pide un código de vinculación (HMS-XXXX).
 * Body: { install_id, secret_hash, model? }  — secret_hash = SHA-256 (hex) del secreto que el reloj
 * genera y guarda localmente; el servidor nunca conoce el secreto.
 */
export async function POST(request: Request) {
  try {
    let body: { install_id?: unknown; secret_hash?: unknown; model?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
    }

    if (!isInstallId(body.install_id) || !isHexHash(body.secret_hash)) {
      return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
    }

    const limited = enforceRateLimits([
      { rule: RATE_RULES.watchPairStartIp, identifier: getClientIp(request) },
      { rule: RATE_RULES.watchPairStartInstall, identifier: body.install_id },
    ]);
    if (limited) return limited;

    const model = typeof body.model === 'string' ? body.model.replace(/[^\w .\-+]/g, '').slice(0, 60) : null;
    const admin = createAdminClient();

    await admin.from('watch_pairings').delete().lt('expires_at', new Date(Date.now() - 3600_000).toISOString());
    await admin.from('watch_pairings').delete().eq('install_id', body.install_id).eq('status', 'pending');

    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const code = generatePairingCode();
      const { data: taken } = await admin
        .from('watch_pairings')
        .select('id')
        .eq('code', code)
        .eq('status', 'pending')
        .gt('expires_at', new Date().toISOString())
        .limit(1);
      if (taken && taken.length > 0) continue;

      const { data, error } = await admin
        .from('watch_pairings')
        .insert({
          code,
          install_id: body.install_id,
          secret_hash: body.secret_hash,
          model,
          expires_at: expiresAt,
        })
        .select('id')
        .single();

      if (error) throw new Error(error.message);
      return NextResponse.json({
        pairing_id: data.id,
        code,
        expires_at: expiresAt,
        expires_in: Math.floor(PAIRING_TTL_MS / 1000),
      });
    }

    throw new Error('No se pudo generar un código único.');
  } catch (e) {
    return serverError('watch:pair:start', e, 'No se pudo generar el código.');
  }
}
