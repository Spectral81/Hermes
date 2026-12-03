import { NextResponse } from 'next/server';
import { createServerClient, type SetAllCookies } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { isPrivilegedRole, validateLogin } from '@uteq/shared';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';

export async function POST(request: Request) {
  const limitedByIp = enforceRateLimits([
    { rule: RATE_RULES.loginIp, identifier: getClientIp(request) },
  ]);
  if (limitedByIp) return limitedByIp;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !key) {
    return NextResponse.json({ error: 'Faltan variables de Supabase en Railway.' }, { status: 500 });
  }

  let validHost = false;
  try {
    validHost = new URL(url).hostname.endsWith('.supabase.co');
  } catch {
    validHost = false;
  }

  if (!validHost || !key.startsWith('eyJ')) {
    return NextResponse.json(
      { error: 'URL debe ser https://xxxxx.supabase.co (NO .com). Revisa Railway.' },
      { status: 500 },
    );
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

  const cookieStore = await cookies();
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll: ((cookiesToSet) => {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options),
          );
        } catch {
          // route handler can set cookies
        }
      }) satisfies SetAllCookies,
    },
  });

  const { error } = await supabase.auth.signInWithPassword({
    email: email!.trim().toLowerCase(),
    password: password!,
  });

  if (error) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: 401 },
    );
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user && !user.email_confirmed_at) {
    await supabase.auth.signOut();
    return NextResponse.json(
      { error: 'Email not confirmed', code: 'email_not_confirmed' },
      { status: 401 },
    );
  }

  let redirectTo = '/mapa';
  const { data: ensuredProfile, error: ensureError } = await supabase.rpc('ensure_my_profile');
  let role = (ensuredProfile as { role?: string } | null)?.role ?? null;

  if ((!role || role === 'estudiante') && user?.id) {
    const { data: profileRow } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();
    if (profileRow?.role) role = profileRow.role as string;
  }

  if (isPrivilegedRole(role)) {
    redirectTo = '/dashboard';
  }

  return NextResponse.json({
    ok: true,
    redirectTo,
    role: role ?? 'estudiante',
    ensureProfileWarning: ensureError?.message ?? null,
  });
}
