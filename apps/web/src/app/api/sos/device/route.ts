import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { dispatchIncidentAlerts } from '@/lib/notifications/dispatch-alert';
import { safeEqual } from '@/lib/security/crypto';
import { serverError } from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';

const CAMPUS_FALLBACK = { lat: 20.6534, lng: -100.4045 };
const SOS_COOLDOWN_MS = 30_000;

function normalizeCode(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

function invalidDevice(): NextResponse {
  return NextResponse.json({ error: 'Dispositivo no autorizado.' }, { status: 401 });
}

/**
 * Endpoint legado para ESP32 (pulsera SOS). Será reemplazado por credencial por dispositivo del reloj.
 * Auth: header X-Hermes-Device-Key = WEARABLE_SOS_KEY
 * Body: { device_code, lat?, lng? }
 * Todas las fallas de identificación devuelven el mismo error para no revelar qué códigos existen.
 */
export async function POST(request: Request) {
  try {
    const limitedByIp = enforceRateLimits([
      { rule: RATE_RULES.sosDeviceIp, identifier: getClientIp(request) },
    ]);
    if (limitedByIp) return limitedByIp;

    const expectedKey = process.env.WEARABLE_SOS_KEY?.trim();
    if (!expectedKey) {
      return NextResponse.json({ error: 'Servicio no disponible.' }, { status: 503 });
    }

    const provided = request.headers.get('x-hermes-device-key')?.trim() ?? '';
    if (!provided || !safeEqual(provided, expectedKey)) return invalidDevice();

    let body: { device_code?: string; lat?: number; lng?: number };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
    }

    const deviceCode = normalizeCode(body.device_code);
    if (!/^[A-Z0-9-]{4,32}$/.test(deviceCode)) return invalidDevice();

    const limitedByCode = enforceRateLimits([
      { rule: RATE_RULES.sosDeviceCode, identifier: deviceCode },
    ]);
    if (limitedByCode) return limitedByCode;

    let lat = Number(body.lat);
    let lng = Number(body.lng);
    const validCoords =
      Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    if (!validCoords) {
      lat = CAMPUS_FALLBACK.lat;
      lng = CAMPUS_FALLBACK.lng;
    }

    const admin = createAdminClient();
    const { data: device, error: deviceErr } = await admin
      .from('wearable_devices')
      .select('id, user_id, active, label, last_sos_at')
      .eq('device_code', deviceCode)
      .maybeSingle();

    if (deviceErr) throw new Error(deviceErr.message);
    if (!device || !device.active) return invalidDevice();

    const { data: profile } = await admin
      .from('profiles')
      .select('id, nombre, apellidos, active')
      .eq('id', device.user_id)
      .maybeSingle();

    if (!profile || profile.active === false) return invalidDevice();

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cooldownCutoffIso = new Date(nowMs - SOS_COOLDOWN_MS).toISOString();
    const previousSosAt = device.last_sos_at as string | null;

    // Reclamo atómico del cooldown para evitar ráfagas concurrentes (TOCTOU).
    const { data: claimed, error: claimErr } = await admin
      .from('wearable_devices')
      .update({ last_sos_at: nowIso, updated_at: nowIso })
      .eq('id', device.id)
      .eq('active', true)
      .or(`last_sos_at.is.null,last_sos_at.lt.${cooldownCutoffIso}`)
      .select('id');

    if (claimErr) throw new Error(claimErr.message);
    if (!claimed || claimed.length === 0) {
      const elapsed = previousSosAt ? nowMs - new Date(previousSosAt).getTime() : 0;
      return NextResponse.json(
        {
          error: 'Espera unos segundos antes de enviar otro SOS.',
          retry_in_ms: Math.max(1000, SOS_COOLDOWN_MS - elapsed),
        },
        { status: 429 },
      );
    }

    const description = `SOS desde pulsera (${device.label}).`;

    const { data: incident, error: incErr } = await admin
      .from('incidents')
      .insert({
        type: 'panico',
        description,
        lat,
        lng,
        created_by: device.user_id,
        status: 'activo',
        notified_at: nowIso,
      })
      .select('id')
      .single();

    if (incErr) {
      await admin
        .from('wearable_devices')
        .update({ last_sos_at: previousSosAt })
        .eq('id', device.id)
        .eq('last_sos_at', nowIso);
      throw new Error(incErr.message);
    }

    void dispatchIncidentAlerts({
      incidentId: String(incident.id),
      type: 'panico',
      description,
      lat,
      lng,
      createdBy: device.user_id,
    }).catch((err) => console.error('[sos/device dispatch]', err));

    return NextResponse.json({ ok: true, incident_id: incident.id });
  } catch (e) {
    return serverError('sos:device', e, 'No se pudo registrar el SOS.');
  }
}
