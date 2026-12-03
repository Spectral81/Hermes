import { NextResponse } from 'next/server';
import { isPrivilegedRole } from '@uteq/shared';
import type { User } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { getRequestUser } from '@/lib/supabase/request-auth';

/** Registra el error real en el servidor y devuelve un mensaje genérico al cliente. */
export function serverError(
  context: string,
  error: unknown,
  publicMessage = 'Ocurrió un error. Inténtalo de nuevo más tarde.',
  status = 500,
): NextResponse {
  console.error(`[${context}]`, error);
  return NextResponse.json({ error: publicMessage }, { status });
}

export function unauthorized(message = 'Inicia sesión para continuar.'): NextResponse {
  return NextResponse.json({ error: message }, { status: 401 });
}

export function forbidden(message = 'No tienes permiso para esta acción.'): NextResponse {
  return NextResponse.json({ error: message }, { status: 403 });
}

export async function getProfileRole(userId: string): Promise<string | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from('profiles')
    .select('role, active')
    .eq('id', userId)
    .maybeSingle();
  if (!data || data.active === false) return null;
  return (data.role as string | null) ?? null;
}

export async function requirePrivilegedUser(
  request: Request,
): Promise<{ user: User; role: string } | NextResponse> {
  const user = await getRequestUser(request);
  if (!user) return unauthorized();
  const role = await getProfileRole(user.id);
  if (!isPrivilegedRole(role)) return forbidden();
  return { user, role: role as string };
}

export async function requireAdminGeneral(
  request: Request,
): Promise<{ user: User; role: string } | NextResponse> {
  const user = await getRequestUser(request);
  if (!user) return unauthorized();
  const role = await getProfileRole(user.id);
  if (role !== 'admin_general') return forbidden();
  return { user, role };
}
