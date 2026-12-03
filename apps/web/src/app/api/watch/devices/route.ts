import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getRequestUser } from '@/lib/supabase/request-auth';
import { serverError, unauthorized } from '@/lib/security/http';

export async function GET(request: Request) {
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const admin = createAdminClient();
    const { data, error } = await admin
      .from('watch_devices')
      .select('id, label, model, linked_at, last_seen_at, last_sos_at')
      .eq('user_id', user.id)
      .eq('status', 'active')
      .order('linked_at', { ascending: false });

    if (error) throw new Error(error.message);
    return NextResponse.json(data ?? []);
  } catch (e) {
    return serverError('watch:devices:list', e, 'No se pudieron cargar los relojes.');
  }
}
