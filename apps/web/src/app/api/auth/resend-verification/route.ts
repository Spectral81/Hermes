import { NextResponse } from 'next/server';
import { isUteqEmail } from '@uteq/shared';
import { sendVerificationEmail } from '@/lib/auth/auth-email';
import { getSafeRequestOrigin } from '@/lib/config';
import { isBrevoConfigured } from '@/lib/notifications/brevo';
import { createAdminClient } from '@/lib/supabase/admin';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';

const GENERIC_OK = {
  ok: true,
  message: 'Si el correo está registrado, recibirás un enlace de verificación.',
};

export async function POST(request: Request) {
  const limitedByIp = enforceRateLimits([
    { rule: RATE_RULES.resendVerificationIp, identifier: getClientIp(request) },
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
    { rule: RATE_RULES.resendVerificationEmail, identifier: email },
  ]);
  if (limitedByEmail) return limitedByEmail;

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from('profiles')
    .select('id')
    .eq('email', email)
    .maybeSingle();
  if (!profile) return NextResponse.json(GENERIC_OK);

  const { data: authData } = await admin.auth.admin.getUserById(profile.id as string);
  if (!authData?.user || authData.user.email_confirmed_at) {
    return NextResponse.json(GENERIC_OK);
  }

  const result = await sendVerificationEmail({
    to: email,
    requestOrigin: getSafeRequestOrigin(request),
  });

  if (!result.ok && !result.skipped) {
    console.error('[resend-verification]', email, result.error);
  }

  return NextResponse.json(GENERIC_OK);
}
