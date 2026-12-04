import { NextResponse } from 'next/server';
import { forbidden, getProfileRole, serverError, unauthorized } from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';
import { sanitizeText } from '@/lib/security/validation';
import { createAdminClient } from '@/lib/supabase/admin';
import { getRequestUser } from '@/lib/supabase/request-auth';

const MAX_WEARABLES_PER_USER = 5;

function normalizeCode(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export async function GET(request: Request) {
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const role = await getProfileRole(user.id);
    if (!role) return forbidden('Tu cuenta no está activa.');

    const admin = createAdminClient();
    const { data, error } = await admin
      .from('wearable_devices')
      .select('id, device_code, label, active, last_sos_at, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return NextResponse.json(data ?? []);
  } catch (e) {
    return serverError('wearables', e, 'Error al listar pulseras.');
  }
}

/** Vincular pulsera: el alumno escribe el código de la etiqueta / firmware. */
export async function POST(request: Request) {
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const limited = enforceRateLimits([
      { rule: RATE_RULES.wearablesWriteUser, identifier: user.id },
      { rule: RATE_RULES.wearablesWriteIp, identifier: getClientIp(request) },
    ]);
    if (limited) return limited;

    const role = await getProfileRole(user.id);
    if (!role) return forbidden('Tu cuenta no está activa.');

    let body: { device_code?: string; label?: string };
    try {
      body = (await request.json()) as { device_code?: string; label?: string };
    } catch {
      return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
    }

    const deviceCode = normalizeCode(body.device_code);
    if (!/^[A-Z0-9-]{4,32}$/.test(deviceCode)) {
      return NextResponse.json(
        { error: 'Código inválido. Usa 4–32 caracteres (A-Z, 0-9, guion).' },
        { status: 400 },
      );
    }

    const rawLabel = typeof body.label === 'string' ? sanitizeText(body.label) : '';
    const label = (rawLabel || 'Pulsera SOS').slice(0, 60);
    const admin = createAdminClient();

    const { count } = await admin
      .from('wearable_devices')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', user.id);

    if ((count ?? 0) >= MAX_WEARABLES_PER_USER) {
      return NextResponse.json(
        { error: `Puedes vincular máximo ${MAX_WEARABLES_PER_USER} pulseras.` },
        { status: 400 },
      );
    }

    const { data: existing, error: findErr } = await admin
      .from('wearable_devices')
      .select('id, user_id')
      .eq('device_code', deviceCode)
      .maybeSingle();

    if (findErr) throw new Error(findErr.message);

    if (existing) {
      if (existing.user_id === user.id) {
        return NextResponse.json({ error: 'Esta pulsera ya está vinculada a tu cuenta.' }, { status: 409 });
      }
      return NextResponse.json(
        { error: 'No se pudo vincular ese código de pulsera.' },
        { status: 409 },
      );
    }

    const { data, error } = await admin
      .from('wearable_devices')
      .insert({
        device_code: deviceCode,
        user_id: user.id,
        label,
        active: true,
      })
      .select('id, device_code, label, active, last_sos_at, created_at')
      .single();

    if (error) throw new Error(error.message);
    return NextResponse.json(data, { status: 201 });
  } catch (e) {
    return serverError('wearables', e, 'Error al vincular pulsera.');
  }
}
