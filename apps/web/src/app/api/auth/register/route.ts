import { NextResponse } from 'next/server';
import { validateRegister } from '@uteq/shared';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  createAuthUserWithAdmin,
  prepareRegistrationSlots,
} from '@/lib/auth/registration-slots';
import { sendVerificationEmail } from '@/lib/auth/auth-email';
import { getSafeRequestOrigin } from '@/lib/config';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';

export async function POST(request: Request) {
  const limited = enforceRateLimits([
    { rule: RATE_RULES.registerIp, identifier: getClientIp(request) },
  ]);
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
  }

  const input = (body ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '');
  const registerInput = {
    matricula: text('matricula'),
    nombre: text('nombre'),
    apellidos: text('apellidos'),
    telefono: text('telefono'),
    email: text('email'),
    password: text('password'),
  };

  const validationError = validateRegister(registerInput);
  if (validationError) {
    return NextResponse.json({ error: validationError }, { status: 400 });
  }

  const email = registerInput.email.trim().toLowerCase();

  const limitedByEmail = enforceRateLimits([
    { rule: RATE_RULES.registerEmail, identifier: email },
  ]);
  if (limitedByEmail) return limitedByEmail;

  const slot = await prepareRegistrationSlots(email, registerInput.matricula.trim());
  if (!slot.ok) {
    return NextResponse.json({ error: slot.error, code: 'already_registered' }, { status: slot.status });
  }

  try {
    const admin = createAdminClient();
    const { data: created, error: createError } = await createAuthUserWithAdmin(admin, {
      email,
      password: registerInput.password,
      matricula: registerInput.matricula,
      nombre: registerInput.nombre,
      apellidos: registerInput.apellidos,
      telefono: registerInput.telefono,
    });

    if (createError) {
      if (/already|registered|exists|duplicate/i.test(createError.message ?? '')) {
        return NextResponse.json(
          { error: 'Este correo ya está registrado. Inicia sesión.', code: 'already_registered' },
          { status: 409 },
        );
      }
      console.error('[register] createUser', createError.message);
      return NextResponse.json(
        { error: 'No se pudo crear la cuenta. Revisa tus datos e inténtalo de nuevo.' },
        { status: 400 },
      );
    }

    if (!created.user?.id) {
      return NextResponse.json({ error: 'No se pudo crear la cuenta.' }, { status: 500 });
    }
  } catch (e) {
    console.error('[register]', e);
    return NextResponse.json(
      { error: 'El registro no está disponible por ahora. Inténtalo más tarde.' },
      { status: 503 },
    );
  }

  const verification = await sendVerificationEmail({
    to: email,
    requestOrigin: getSafeRequestOrigin(request),
  });
  if (!verification.ok) {
    console.error('[register] verification email', email, verification.error);
  }

  return NextResponse.json({
    ok: true,
    email,
    autoLogin: false,
    needsVerification: true,
    message: 'Te enviamos un enlace de verificación a tu correo institucional.',
  });
}
