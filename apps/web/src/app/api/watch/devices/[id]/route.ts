import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getRequestUser } from '@/lib/supabase/request-auth';
import { forbidden, getProfileRole, serverError, unauthorized } from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';
import { isUuid, logWatchAction } from '@/lib/watch/device';

/** Desvincular un reloj (dueño o administrador general). Revoca la credencial de inmediato. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    if (!isUuid(id)) return NextResponse.json({ error: 'Reloj no encontrado.' }, { status: 404 });

    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const limited = enforceRateLimits([
      { rule: RATE_RULES.watchPairConfirmIp, identifier: getClientIp(request) },
    ]);
    if (limited) return limited;

    const admin = createAdminClient();
    const { data: device, error } = await admin
      .from('watch_devices')
      .select('id, user_id, status')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!device || device.status !== 'active') {
      return NextResponse.json({ error: 'Reloj no encontrado.' }, { status: 404 });
    }

    if (device.user_id !== user.id) {
      const role = await getProfileRole(user.id);
      if (role !== 'admin_general') return forbidden();
    }

    const { error: updErr } = await admin
      .from('watch_devices')
      .update({ status: 'revoked', revoked_at: new Date().toISOString(), revoked_by: user.id })
      .eq('id', device.id)
      .eq('status', 'active');
    if (updErr) throw new Error(updErr.message);

    await logWatchAction(device.user_id, device.id, 'unlinked', {
      by: user.id,
      by_owner: device.user_id === user.id,
    });

    return NextResponse.json({ ok: true });
  } catch (e) {
    return serverError('watch:devices:delete', e, 'No se pudo desvincular el reloj.');
  }
}
