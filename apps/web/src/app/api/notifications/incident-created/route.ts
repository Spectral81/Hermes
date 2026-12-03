import { NextResponse } from 'next/server';
import type { IncidentType } from '@uteq/shared';
import { claimIncidentNotification } from '@/lib/notifications/claim';
import { dispatchIncidentAlerts } from '@/lib/notifications/dispatch-alert';
import { RATE_RULES, enforceRateLimits } from '@/lib/security/rate-limit';
import { forbidden, serverError, unauthorized } from '@/lib/security/http';
import { isUuid } from '@/lib/security/validation';
import { createAdminClient } from '@/lib/supabase/admin';
import { getRequestUser } from '@/lib/supabase/request-auth';

const MAX_AGE_MS = 5 * 60 * 1000;

/**
 * Dispara email, WhatsApp SOS y push tras crear un incidente vía RPC (app móvil).
 * El contenido se toma de la base de datos, nunca del cuerpo de la petición.
 */
export async function POST(request: Request) {
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const limited = enforceRateLimits([
      { rule: RATE_RULES.notifyUser, identifier: `created:${user.id}` },
    ]);
    if (limited) return limited;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
    }

    const incidentId = (body as { incidentId?: unknown } | null)?.incidentId;
    if (!isUuid(incidentId)) {
      return NextResponse.json({ error: 'Datos incompletos' }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data: incident, error } = await admin
      .from('incidents')
      .select('id, type, description, lat, lng, created_by, created_at')
      .eq('id', incidentId)
      .maybeSingle();

    if (error) return serverError('notifications:incident-created', error);
    if (!incident) {
      return NextResponse.json({ error: 'Reporte no encontrado.' }, { status: 404 });
    }
    if (incident.created_by !== user.id) return forbidden();

    const age = Date.now() - new Date(incident.created_at as string).getTime();
    if (!Number.isFinite(age) || age > MAX_AGE_MS) {
      return NextResponse.json({ ok: true, skipped: 'expired' });
    }

    const claimed = await claimIncidentNotification(admin, incident.id as string, 'notified_at');
    if (!claimed) return NextResponse.json({ ok: true, skipped: 'already_sent' });

    void dispatchIncidentAlerts({
      incidentId: incident.id as string,
      type: incident.type as IncidentType,
      description: String(incident.description ?? ''),
      lat: Number(incident.lat),
      lng: Number(incident.lng),
      createdBy: user.id,
    }).catch((e) => console.error('[incident-created]', e));

    return NextResponse.json({ ok: true });
  } catch (e) {
    return serverError('notifications:incident-created', e);
  }
}
