import { NextResponse } from 'next/server';
import type { IncidentType } from '@uteq/shared';
import { claimIncidentNotification } from '@/lib/notifications/claim';
import { dispatchVerifiedPush } from '@/lib/notifications/dispatch-push';
import { RATE_RULES, enforceRateLimits } from '@/lib/security/rate-limit';
import { serverError, unauthorized } from '@/lib/security/http';
import { isUuid } from '@/lib/security/validation';
import { createAdminClient } from '@/lib/supabase/admin';
import { getRequestUser } from '@/lib/supabase/request-auth';

const MAX_AGE_MS = 15 * 60 * 1000;

/**
 * Dispara push cuando un reporte alcanza 3 validaciones.
 * Solo procede si la base de datos confirma la verificación reciente; el contenido sale de la BD.
 */
export async function POST(request: Request) {
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const limited = enforceRateLimits([
      { rule: RATE_RULES.notifyUser, identifier: `verified:${user.id}` },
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
      .select('id, type, description, lat, lng, verified, verified_at')
      .eq('id', incidentId)
      .maybeSingle();

    if (error) return serverError('notifications:incident-verified', error);
    if (!incident) {
      return NextResponse.json({ error: 'Reporte no encontrado.' }, { status: 404 });
    }

    const verifiedAt = incident.verified_at
      ? Date.now() - new Date(incident.verified_at as string).getTime()
      : Number.POSITIVE_INFINITY;
    if (!incident.verified || verifiedAt > MAX_AGE_MS) {
      return NextResponse.json({ ok: true, skipped: 'not_recently_verified' });
    }

    const claimed = await claimIncidentNotification(
      admin,
      incident.id as string,
      'verified_notified_at',
    );
    if (!claimed) return NextResponse.json({ ok: true, skipped: 'already_sent' });

    void dispatchVerifiedPush({
      incidentId: incident.id as string,
      type: incident.type as IncidentType,
      description: String(incident.description ?? ''),
      lat: Number(incident.lat),
      lng: Number(incident.lng),
    }).catch((e) => console.error('[push/incident-verified]', e));

    return NextResponse.json({ ok: true });
  } catch (e) {
    return serverError('notifications:incident-verified', e);
  }
}
