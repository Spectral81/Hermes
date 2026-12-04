import { createServerClient, type SetAllCookies } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';

const PROTECTED_PREFIXES = ['/mapa', '/dashboard', '/eventos', '/perfil', '/mis-reportes', '/asistente'];
const PRIVILEGED_ROLES = new Set([
  'admin_general',
  'responsable_robos',
  'responsable_accidentes',
  'responsable_infraestructura',
]);

function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function redirectKeepingSession(response: NextResponse, url: URL) {
  const redirect = NextResponse.redirect(url);
  for (const cookie of response.cookies.getAll()) {
    redirect.cookies.set(cookie);
  }
  return redirect;
}

/** La consulta directa a profiles puede fallar por RLS; el panel usa la misma RPC. */
async function readStaffRole(
  supabase: ReturnType<typeof createServerClient>,
  userId: string,
): Promise<string | null> {
  const { data, error } = await supabase.rpc('ensure_my_profile');
  const raw = Array.isArray(data) ? data[0] : data;
  if (!error && raw && typeof raw === 'object') {
    const row = raw as { role?: string | null; active?: boolean | null };
    if (row.active === false) return null;
    if (typeof row.role === 'string' && row.role.length > 0) return row.role;
  }

  try {
    const admin = createAdminClient();
    const { data: profile } = await admin
      .from('profiles')
      .select('role, active')
      .eq('id', userId)
      .maybeSingle();
    if (!profile || profile.active === false) return null;
    return (profile.role as string | null) ?? null;
  } catch {
    return null;
  }
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (!isProtectedPath(pathname)) return NextResponse.next();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll: ((cookiesToSet) => {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
      }) satisfies SetAllCookies,
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || !user.email_confirmed_at) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', pathname);
    return redirectKeepingSession(response, loginUrl);
  }

  if (pathname === '/dashboard' || pathname.startsWith('/dashboard/')) {
    const role = await readStaffRole(supabase, user.id);
    if (!PRIVILEGED_ROLES.has(role ?? '')) {
      return redirectKeepingSession(response, new URL('/mapa', request.url));
    }
  }

  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|api/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
