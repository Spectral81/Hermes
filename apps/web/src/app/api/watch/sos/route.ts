import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { dispatchIncidentAlerts } from '@/lib/notifications/dispatch-alert';
import { serverError } from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';
import {
  CAMPUS_FALLBACK,
  SOS_COOLDOWN_MS,
  authenticateWatch,
  logWatchAction,
} from '@/lib/watch/device';

const SOURCES = ['watch', 'phone', 'approx'] as const;
type Source = (typeof SOURCES)[number];

/**
 * SOS desde el reloj vinculado. Header: Authorization: Bearer <device_id>.<secret>
 * Body: { lat?, lng?, accuracy?, source?: 'watch' | 'phone' | 'approx' }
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
      { rule: RATE_RULES.watchSosDevice, identifier: auth.device.id },
    ]);
    if (limitedDevice) return limitedDevice;

    let body: { lat?: unknown; lng?: unknown; accuracy?: unknown; source?: unknown } = {};
    try {
      body = (await request.json()) as typeof body;
    } catch {
      body = {};
    }

    let lat = typeof body.lat === 'number' ? body.lat : Number(body.lat);
    let lng = typeof body.lng === 'number' ? body.lng : Number(body.lng);
    let source: Source = SOURCES.includes(body.source as Source) ? (body.source as Source) : 'watch';
    const validCoords =
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      Math.abs(lat) <= 90 &&
      Math.abs(lng) <= 180 &&
      !(lat === 0 && lng === 0);

    if (!validCoords || source === 'approx') {
      lat = CAMPUS_FALLBACK.lat;
      lng = CAMPUS_FALLBACK.lng;
      source = 'approx';
    }

    const accuracy = Number(body.accuracy);
    const accuracyText =
      Number.isFinite(accuracy) && accuracy > 0 && accuracy < 100_000 ? ` (±${Math.round(accuracy)} m)` : '';

    const admin = createAdminClient();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const previousSos = auth.device.last_sos_at;

    // Tiempo de espera aplicado en el servidor de forma atómica (anti-disparos).
    const cooldownCutoff = new Date(now - SOS_COOLDOWN_MS).toISOString();
    const { data: claimed, error: claimErr } = await admin
      .from('watch_devices')
      .update({ last_sos_at: nowIso })
      .eq('id', auth.device.id)
      .eq('status', 'active')
      .or(`last_sos_at.is.null,last_sos_at.lt.${cooldownCutoff}`)
      .select('id')
      .maybeSingle();
    if (claimErr) throw new Error(claimErr.message);

    if (!claimed) {
      const last = previousSos ? new Date(previousSos).getTime() : now;
      const { data: fresh } = await admin
        .from('watch_devices')
        .select('last_sos_at')
        .eq('id', auth.device.id)
        .maybeSingle();
      const lastSos = fresh?.last_sos_at ? new Date(fresh.last_sos_at).getTime() : last;
      const retryInMs = Math.max(1000, SOS_COOLDOWN_MS - (now - lastSos));
      return NextResponse.json(
        { error: 'Espera unos segundos antes de enviar otro SOS.', code: 'cooldown', retry_in_ms: retryInMs },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(retryInMs / 1000)) } },
      );
    }

    const description =
      source === 'approx'
        ? 'SOS desde reloj inteligente. Ubicación aproximada del campus.'
        : `SOS desde reloj inteligente${source === 'phone' ? ' (ubicación del teléfono)' : ''}${accuracyText}.`;

    const { data: incident, error: incErr } = await admin
      .from('incidents')
      .insert({
        type: 'panico',
        description,
        lat,
        lng,
        created_by: auth.device.user_id,
        status: 'activo',
        notified_at: nowIso,
      })
      .select('id')
      .single();

    if (incErr) {
      await admin
        .from('watch_devices')
        .update({ last_sos_at: previousSos })
        .eq('id', auth.device.id);
      throw new Error(incErr.message);
    }

    await logWatchAction(auth.device.user_id, auth.device.id, 'sos', {
      incident_id: incident.id,
      source,
    });

    void dispatchIncidentAlerts({
      incidentId: String(incident.id),
      type: 'panico',
      description,
      lat,
      lng,
      createdBy: auth.device.user_id,
    }).catch((err) => console.error('[watch:sos dispatch]', err));

    return NextResponse.json({
      ok: true,
      incident_id: incident.id,
      cooldown_ms: SOS_COOLDOWN_MS,
      location_source: source,
    });
  } catch (e) {
    return serverError('watch:sos', e, 'No se pudo registrar el SOS.');
  }
}
