import { NextResponse } from 'next/server';

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 50_000;

function sweep(now: number) {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  if (buckets.size >= MAX_BUCKETS) buckets.clear();
}

export interface RateLimitRule {
  /** Identifica la regla, p. ej. "login:ip". */
  name: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Límite de ventana fija en memoria. Railway ejecuta una sola instancia, por lo que
 * es suficiente; si se escala a varias réplicas hay que moverlo a Redis/Supabase.
 */
export function consumeRateLimit(rule: RateLimitRule, identifier: string): RateLimitResult {
  const now = Date.now();
  sweep(now);

  const key = `${rule.name}:${identifier}`;
  const current = buckets.get(key);

  if (!current || current.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + rule.windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  current.count += 1;
  if (current.count > rule.limit) {
    return { allowed: false, retryAfterSeconds: Math.ceil((current.resetAt - now) / 1000) };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function getClientIp(request: Request): string {
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}

export function tooManyRequests(retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    { error: 'Demasiados intentos. Espera un momento e inténtalo de nuevo.', code: 'rate_limited' },
    { status: 429, headers: { 'Retry-After': String(Math.max(1, retryAfterSeconds)) } },
  );
}

/** Consulta si un identificador ya agotó su límite sin consumir un intento. */
export function isRateLimited(rule: RateLimitRule, identifier: string): RateLimitResult {
  const now = Date.now();
  const current = buckets.get(`${rule.name}:${identifier}`);
  if (current && current.resetAt > now && current.count >= rule.limit) {
    return { allowed: false, retryAfterSeconds: Math.ceil((current.resetAt - now) / 1000) };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

/** Devuelve una respuesta 429 si alguna regla se excede, o null si puede continuar. */
export function enforceRateLimits(
  checks: Array<{ rule: RateLimitRule; identifier: string }>,
): NextResponse | null {
  for (const { rule, identifier } of checks) {
    const result = consumeRateLimit(rule, identifier);
    if (!result.allowed) return tooManyRequests(result.retryAfterSeconds);
  }
  return null;
}

export const RATE_RULES = {
  loginIp: { name: 'login:ip', limit: 15, windowMs: 15 * 60_000 },
  loginEmail: { name: 'login:email', limit: 10, windowMs: 15 * 60_000 },
  registerIp: { name: 'register:ip', limit: 5, windowMs: 60 * 60_000 },
  registerEmail: { name: 'register:email', limit: 3, windowMs: 60 * 60_000 },
  checkRegistrationIp: { name: 'check-registration:ip', limit: 30, windowMs: 60_000 },
  forgotPasswordIp: { name: 'forgot-password:ip', limit: 5, windowMs: 15 * 60_000 },
  forgotPasswordEmail: { name: 'forgot-password:email', limit: 3, windowMs: 60 * 60_000 },
  resendVerificationIp: { name: 'resend-verification:ip', limit: 5, windowMs: 15 * 60_000 },
  resendVerificationEmail: { name: 'resend-verification:email', limit: 3, windowMs: 60 * 60_000 },
  chatUser: { name: 'chat:user', limit: 12, windowMs: 60_000 },
  chatIp: { name: 'chat:ip', limit: 40, windowMs: 60_000 },
  incidentCreateUser: { name: 'incident-create:user', limit: 5, windowMs: 10 * 60_000 },
  incidentCreateIp: { name: 'incident-create:ip', limit: 20, windowMs: 10 * 60_000 },
  notifyUser: { name: 'notify:user', limit: 10, windowMs: 10 * 60_000 },
  sosDeviceIp: { name: 'sos-device:ip', limit: 20, windowMs: 60_000 },
  sosDeviceCode: { name: 'sos-device:code', limit: 6, windowMs: 60_000 },
  watchPairStartIp: { name: 'watch-pair-start:ip', limit: 10, windowMs: 15 * 60_000 },
  watchPairStartInstall: { name: 'watch-pair-start:install', limit: 6, windowMs: 15 * 60_000 },
  watchPairPollIp: { name: 'watch-pair-poll:ip', limit: 120, windowMs: 60_000 },
  watchPairPollId: { name: 'watch-pair-poll:id', limit: 30, windowMs: 60_000 },
  watchPairConfirmUser: { name: 'watch-pair-confirm:user', limit: 10, windowMs: 10 * 60_000 },
  watchPairConfirmIp: { name: 'watch-pair-confirm:ip', limit: 30, windowMs: 10 * 60_000 },
  watchPairConfirmFailUser: { name: 'watch-pair-confirm-fail:user', limit: 5, windowMs: 10 * 60_000 },
  watchApiIp: { name: 'watch-api:ip', limit: 60, windowMs: 60_000 },
  watchAuthFailIp: { name: 'watch-auth-fail:ip', limit: 15, windowMs: 15 * 60_000 },
  watchSosDevice: { name: 'watch-sos:device', limit: 6, windowMs: 60_000 },
  eventsWriteUser: { name: 'events-write:user', limit: 20, windowMs: 10 * 60_000 },
  incidentLikeUser: { name: 'incident-like:user', limit: 30, windowMs: 60_000 },
  wearablesWriteUser: { name: 'wearables-write:user', limit: 10, windowMs: 15 * 60_000 },
  wearablesWriteIp: { name: 'wearables-write:ip', limit: 20, windowMs: 15 * 60_000 },
  emailTestIp: { name: 'email-test:ip', limit: 5, windowMs: 15 * 60_000 },
} satisfies Record<string, RateLimitRule>;
