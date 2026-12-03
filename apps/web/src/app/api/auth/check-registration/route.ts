import { NextResponse } from 'next/server';
import { checkRegistrationAvailability } from '@/lib/auth/registration-slots';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';

export async function POST(request: Request) {
  const limited = enforceRateLimits([
    { rule: RATE_RULES.checkRegistrationIp, identifier: getClientIp(request) },
  ]);
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
  }

  const input = (body ?? {}) as Record<string, unknown>;
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const matricula = typeof input.matricula === 'string' ? input.matricula.trim() : '';

  if (!email && !matricula) {
    return NextResponse.json({ error: 'Indica correo o matrícula.' }, { status: 400 });
  }
  if (email.length > 254 || matricula.length > 20) {
    return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
  }

  const availability = await checkRegistrationAvailability(email, matricula);
  return NextResponse.json(availability);
}
