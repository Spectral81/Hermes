import { INCIDENT_LABELS, INCIDENT_NEARBY_RADIUS_M, type IncidentType } from '@uteq/shared';
import { createAdminClient } from '@/lib/supabase/admin';
import { isFcmConfigured, sendFcmToTokens } from './fcm';

/** Un aviso al reloj pierde valor rápido: si no se entrega en una hora, se descarta. */
const WATCH_TTL_SECONDS = 60 * 60;

/** Alerta validada por la comunidad: solo a relojes cerca del lugar del reporte. */
export async function dispatchWatchValidatedPush(input: {
  incidentId: string;
  type: IncidentType;
  lat: number;
  lng: number;
}): Promise<void> {
  if (!isFcmConfigured()) return;

  const admin = createAdminClient();
  const { data, error } = await admin.rpc('nearby_watch_tokens', {
    p_lat: input.lat,
    p_lng: input.lng,
    p_radius_m: INCIDENT_NEARBY_RADIUS_M,
  });

  if (error) {
    console.error('[push/watch] nearby_watch_tokens', error.message);
    return;
  }

  const tokens = ((data ?? []) as { fcm_token: string }[]).map((r) => r.fcm_token).filter(Boolean);
  if (tokens.length === 0) {
    console.info('[push/watch] sin relojes cerca de la alerta validada', { incidentId: input.incidentId });
    return;
  }

  const label = INCIDENT_LABELS[input.type];
  const result = await sendFcmToTokens(tokens, {
    title: `Ten cuidado · ${label}`,
    body: `Se validó una alerta cerca de ti: ${label}.`,
    data: { incident_id: input.incidentId, action: 'verified', type: input.type },
    dataOnly: true,
    ttlSeconds: WATCH_TTL_SECONDS,
  });

  console.info('[push/watch] alerta validada cercana', {
    incidentId: input.incidentId,
    tokens: tokens.length,
    ...result,
  });
}

/** Nuevo evento de campus: aviso informativo a todos los relojes (el reloj no permite registrarse). */
export async function dispatchWatchEventPush(input: {
  eventId: string;
  title: string;
  locationLabel?: string;
}): Promise<void> {
  if (!isFcmConfigured()) return;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from('watch_devices')
    .select('fcm_token')
    .eq('status', 'active')
    .not('fcm_token', 'is', null);

  if (error) {
    console.error('[push/watch] watch_devices evento', error.message);
    return;
  }

  const tokens = (data ?? []).map((r) => r.fcm_token as string).filter(Boolean);
  if (tokens.length === 0) return;

  const result = await sendFcmToTokens(tokens, {
    title: `Nuevo evento · ${input.title}`,
    body: input.locationLabel ? `${input.locationLabel}. Regístrate desde tu teléfono.` : 'Regístrate desde tu teléfono.',
    data: { event_id: input.eventId, action: 'event' },
    dataOnly: true,
    ttlSeconds: WATCH_TTL_SECONDS,
  });

  console.info('[push/watch] evento creado', { eventId: input.eventId, tokens: tokens.length, ...result });
}
