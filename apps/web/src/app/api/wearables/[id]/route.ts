import { NextResponse } from 'next/server';
import { forbidden, getProfileRole, serverError, unauthorized } from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';
import { isUuid } from '@/lib/security/validation';
import { createAdminClient } from '@/lib/supabase/admin';
import { getRequestUser } from '@/lib/supabase/request-auth';

type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, context: Ctx) {
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const limited = enforceRateLimits([
      { rule: RATE_RULES.wearablesWriteUser, identifier: user.id },
      { rule: RATE_RULES.wearablesWriteIp, identifier: getClientIp(request) },
    ]);
    if (limited) return limited;

    const role = await getProfileRole(user.id);
    if (!role) return forbidden('Tu cuenta no está activa.');

    const { id } = await context.params;
    if (!isUuid(id)) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });

    const admin = createAdminClient();
    const { data: row } = await admin
      .from('wearable_devices')
      .select('id, user_id')
      .eq('id', id)
      .maybeSingle();

    if (!row) return NextResponse.json({ error: 'Pulsera no encontrada' }, { status: 404 });
    if (row.user_id !== user.id) {
      return forbidden('No autorizado');
    }

    const { error } = await admin.from('wearable_devices').delete().eq('id', id);
    if (error) throw new Error(error.message);

    return NextResponse.json({ ok: true });
  } catch (e) {
    return serverError('wearables/id', e, 'Error al desvincular.');
  }
}
