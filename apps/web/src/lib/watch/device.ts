import { createHash, randomInt } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { safeEqual } from '@/lib/security/crypto';
import {
  RATE_RULES,
  consumeRateLimit,
  getClientIp,
  isRateLimited,
  tooManyRequests,
} from '@/lib/security/rate-limit';

export const PAIRING_TTL_MS = 10 * 60_000;
export const TOKEN_TTL_MS = 90 * 24 * 60 * 60_000;
export const SOS_COOLDOWN_MS = 30_000;
export const MAX_WATCHES_PER_USER = 3;
export const CAMPUS_FALLBACK = { lat: 20.6534, lng: -100.4045 };

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generatePairingCode(): string {
  let suffix = '';
  for (let i = 0; i < 4; i += 1) suffix += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `HMS-${suffix}`;
}

export function normalizePairingCode(raw: unknown): string | null {
  const value = String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const body = value.startsWith('HMS') ? value.slice(3) : value;
  if (!/^[A-HJ-NP-Z2-9]{4}$/.test(body)) return null;
  return `HMS-${body}`;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function isInstallId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(value);
}

export function isHexHash(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

/** "Edgar C." — nombre corto para la pantalla del reloj. */
export function shortDisplayName(nombre?: string | null, apellidos?: string | null): string {
  const first = (nombre ?? '').trim().split(/\s+/)[0] ?? '';
  const initial = (apellidos ?? '').trim().charAt(0).toUpperCase();
  const name = first || 'Usuario';
  return initial ? `${name} ${initial}.` : name;
}

export async function logWatchAction(
  userId: string | null,
  deviceId: string | null,
  action: string,
  meta: Record<string, unknown> = {},
) {
  try {
    const admin = createAdminClient();
    await admin.from('watch_audit_log').insert({ user_id: userId, device_id: deviceId, action, meta });
  } catch (e) {
    console.error('[watch:audit]', e);
  }
}

export interface AuthenticatedWatch {
  device: {
    id: string;
    user_id: string;
    label: string;
    install_id: string;
    last_sos_at: string | null;
  };
  profile: { id: string; nombre: string | null; apellidos: string | null };
}

function deviceReject(code: 'invalid' | 'device_revoked' | 'device_expired', status = 401) {
  const message =
    code === 'device_revoked'
      ? 'Este reloj fue desvinculado.'
      : code === 'device_expired'
        ? 'La sesión del reloj expiró. Vincúlalo de nuevo.'
        : 'Reloj no autorizado.';
  return NextResponse.json({ error: message, code }, { status });
}

/**
 * Autentica una petición del reloj: `Authorization: Bearer <device_id>.<secret>`.
 * Los fallos se cuentan por IP y, al llegar al límite, se bloquea temporalmente.
 */
export async function authenticateWatch(
  request: Request,
): Promise<AuthenticatedWatch | NextResponse> {
  const ip = getClientIp(request);

  const blocked = isRateLimited(RATE_RULES.watchAuthFailIp, ip);
  if (!blocked.allowed) return tooManyRequests(blocked.retryAfterSeconds);

  const fail = (code: 'invalid' | 'device_revoked' | 'device_expired') => {
    consumeRateLimit(RATE_RULES.watchAuthFailIp, ip);
    return deviceReject(code);
  };

  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer ([0-9a-fA-F-]{36})\.([A-Za-z0-9_-]{32,128})$/.exec(header);
  if (!match) return fail('invalid');
  const [, deviceId, secret] = match;

  const admin = createAdminClient();
  const { data: device, error } = await admin
    .from('watch_devices')
    .select('id, user_id, label, install_id, token_hash, status, token_expires_at, last_seen_at, last_sos_at')
    .eq('id', deviceId.toLowerCase())
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!device || !safeEqual(sha256Hex(secret), device.token_hash)) return fail('invalid');
  if (device.status !== 'active') return fail('device_revoked');
  if (new Date(device.token_expires_at).getTime() < Date.now()) return fail('device_expired');

  const { data: profile } = await admin
    .from('profiles')
    .select('id, nombre, apellidos, active')
    .eq('id', device.user_id)
    .maybeSingle();
  if (!profile || profile.active === false) return fail('invalid');

  const now = Date.now();
  const lastSeen = device.last_seen_at ? new Date(device.last_seen_at).getTime() : 0;
  if (now - lastSeen > 60_000) {
    await admin
      .from('watch_devices')
      .update({
        last_seen_at: new Date(now).toISOString(),
        token_expires_at: new Date(now + TOKEN_TTL_MS).toISOString(),
      })
      .eq('id', device.id);
  }

  return {
    device: {
      id: device.id,
      user_id: device.user_id,
      label: device.label,
      install_id: device.install_id,
      last_sos_at: device.last_sos_at,
    },
    profile: { id: profile.id, nombre: profile.nombre, apellidos: profile.apellidos },
  };
}
