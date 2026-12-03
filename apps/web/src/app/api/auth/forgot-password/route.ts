import { NextResponse } from 'next/server';
import { isUteqEmail } from '@uteq/shared';
import { sendPasswordResetEmail } from '@/lib/auth/auth-email';
import { getSafeRequestOrigin } from '@/lib/config';
import { isBrevoConfigured } from '@/lib/notifications/brevo';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';

const GENERIC_OK = {
  ok: true,
  message: 'Si el correo está registrado, recibirás un enlace para restablecer tu contraseña.',
};

export async function POST(request: Request) {
  const limitedByIp = enforceRateLimits([
    { rule: RATE_RULES.forgotPasswordIp, identifier: getClientIp(request) },
  ]);
  if (limitedByIp) return limitedByIp;

  if (!isBrevoConfigured()) {
    return NextResponse.json(
      { error: 'El envío de correo no está disponible por ahora.' },
      { status: 503 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
  }

  const rawEmail = (body as { email?: unknown } | null)?.email;
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  if (!email) {
    return NextResponse.json({ error: 'El correo es obligatorio.' }, { status: 400 });
  }

  if (!isUteqEmail(email)) {
    return NextResponse.json({ error: 'Usa tu correo institucional @uteq.edu.mx.' }, { status: 400 });
  }

  const limitedByEmail = enforceRateLimits([
    { rule: RATE_RULES.forgotPasswordEmail, identifier: email },
  ]);
  if (limitedByEmail) return limitedByEmail;

  const result = await sendPasswordResetEmail({
    to: email,
    requestOrigin: getSafeRequestOrigin(request),
  });

  if (!result.ok) {
    // Misma respuesta exista o no la cuenta, para no revelar qué correos están registrados.
    console.error('[forgot-password]', email, result.error);
  }

  return NextResponse.json(GENERIC_OK);
}
