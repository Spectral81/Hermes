import { NextResponse } from 'next/server';
import { requireAdminGeneral, serverError } from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits } from '@/lib/security/rate-limit';
import { isUuid } from '@/lib/security/validation';
import type { VendorApplicationStatus } from '@uteq/shared';
import { dispatchApplicationAcceptedPush } from '@/lib/notifications/dispatch-event';
import { createAdminClient } from '@/lib/supabase/admin';

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; appId: string }> },
) {
  const { id, appId } = await params;
  if (!isUuid(id) || !isUuid(appId)) {
    return NextResponse.json({ error: 'Identificador inválido' }, { status: 400 });
  }
  try {
    const auth = await requireAdminGeneral(request);
    if (auth instanceof NextResponse) return auth;

    const limited = enforceRateLimits([
      { rule: RATE_RULES.eventsWriteUser, identifier: auth.user.id },
    ]);
    if (limited) return limited;

    let body: { status?: VendorApplicationStatus };
    try {
      body = (await request.json()) as { status?: VendorApplicationStatus };
    } catch {
      return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
    }
    if (!body.status || !['aceptado', 'rechazado', 'pendiente'].includes(body.status)) {
      return NextResponse.json({ error: 'status inválido' }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data: currentApp } = await admin
      .from('event_vendor_applications')
      .select('id, status')
      .eq('id', appId)
      .eq('event_id', id)
      .maybeSingle();

    if (!currentApp) {
      return NextResponse.json({ error: 'Solicitud no encontrada' }, { status: 404 });
    }

    if (body.status === 'aceptado' && currentApp.status !== 'aceptado') {
      const { data: event } = await admin.from('campus_events').select('max_vendors').eq('id', id).maybeSingle();
      const { count } = await admin
        .from('event_vendor_applications')
        .select('*', { count: 'exact', head: true })
        .eq('event_id', id)
        .eq('status', 'aceptado');
      if (event && (count ?? 0) >= (event.max_vendors as number)) {
        return NextResponse.json({ error: 'Cupo lleno' }, { status: 400 });
      }
    }

    const { data, error } = await admin
      .from('event_vendor_applications')
      .update({ status: body.status, updated_at: new Date().toISOString() })
      .eq('id', appId)
      .eq('event_id', id)
      .select('*')
      .single();

    if (error) return serverError('events/id/applications/appId', error);

    if (body.status === 'aceptado' && data) {
      const { data: event } = await admin
        .from('campus_events')
        .select('title')
        .eq('id', id)
        .maybeSingle();

      void dispatchApplicationAcceptedPush({
        userId: data.user_id as string,
        eventId: id,
        eventTitle: (event?.title as string) ?? 'Evento',
        businessName: data.business_name as string,
      }).catch((err) => console.error('[dispatchApplicationAcceptedPush]', err));
    }

    return NextResponse.json(data);
  } catch (e) {
    return serverError('events/id/applications/appId', e, 'Error al revisar solicitud.');
  }
}
