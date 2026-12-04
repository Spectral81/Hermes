import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { validateLogin } from '@uteq/shared';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';

export async function POST(request: Request) {
  const limitedByIp = enforceRateLimits([
    { rule: RATE_RULES.loginIp, identifier: getClientIp(request) },
  ]);
  if (limitedByIp) return limitedByIp;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !key) {
    return NextResponse.json({ error: 'Faltan variables de Supabase en el servidor.' }, { status: 500 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
  }

  const { email, password } = body as { email?: string; password?: string };
  const validationError = validateLogin({ email: email ?? '', password: password ?? '' });
  if (validationError) {
    return NextResponse.json({ error: validationError }, { status: 400 });
  }

  const limitedByEmail = enforceRateLimits([
    { rule: RATE_RULES.loginEmail, identifier: email!.trim().toLowerCase() },
  ]);
  if (limitedByEmail) return limitedByEmail;

  const supabase = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data, error } = await supabase.auth.signInWithPassword({
    email: email!.trim().toLowerCase(),
    password: password!,
  });

  if (error) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: 401 });
  }

  if (data.user && !data.user.email_confirmed_at) {
    return NextResponse.json(
      { error: 'Email not confirmed', code: 'email_not_confirmed' },
      { status: 401 },
    );
  }

  if (!data.session) {
    return NextResponse.json({ error: 'No se pudo crear la sesión.' }, { status: 500 });
  }

  if (data.user?.id) {
    const authed = createClient(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${data.session.access_token}` } },
    });
    const { data: profileRow } = await authed
      .from('profiles')
      .select('active')
      .eq('id', data.user.id)
      .maybeSingle();
    if (profileRow?.active === false) {
      return NextResponse.json(
        { error: 'Tu cuenta está desactivada. Contacta al administrador.', code: 'account_inactive' },
        { status: 403 },
      );
    }
  }

  return NextResponse.json({
    ok: true,
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
}
