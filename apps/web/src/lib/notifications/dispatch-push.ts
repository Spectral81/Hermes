import { INCIDENT_LABELS, INCIDENT_NEARBY_RADIUS_M, type IncidentType } from '@uteq/shared';
import { createAdminClient } from '@/lib/supabase/admin';
import { dispatchWatchValidatedPush } from './dispatch-watch';
import { isFcmConfigured, sendFcmToTokens } from './fcm';

const VALIDATION_RADIUS_M = INCIDENT_NEARBY_RADIUS_M;
/** Tipos que piden confirmación a usuarios cercanos (web y móvil). */
const VALIDATION_TYPES: IncidentType[] = ['robo', 'accidente'];

export interface PushIncidentInput {
  incidentId: string;
  type: IncidentType;
  description: string;
  lat: number;
  lng: number;
  createdBy?: string;
}

/** Push a usuarios cercanos para validar un reporte (robo y accidente). Misma ruta web/móvil. */
export async function dispatchNearbyValidationPush(input: PushIncidentInput): Promise<void> {
  if (!isFcmConfigured()) {
    console.warn('[push] FCM no configurado en Railway — omitiendo push cercano');
    return;
  }
  if (!VALIDATION_TYPES.includes(input.type)) {
    console.info('[push] tipo no requiere validación cercana:', input.type);
    return;
  }

  const admin = createAdminClient();
  const { data: nearby, error } = await admin.rpc('nearby_device_tokens', {
    p_lat: input.lat,
    p_lng: input.lng,
    p_radius_m: VALIDATION_RADIUS_M,
  });

  if (error) {
    console.error('[push] nearby_device_tokens', error.message);
    return;
  }

  const rows = (nearby ?? []) as { token: string; user_id: string }[];
  const tokens = rows
    .filter((r) => !input.createdBy || r.user_id !== input.createdBy)
    .map((r) => r.token);

  if (tokens.length === 0) {
    console.warn('[push] sin tokens cercanos con GPS', {
      incidentId: input.incidentId,
      type: input.type,
      nearbyRaw: rows.length,
      radiusM: VALIDATION_RADIUS_M,
      hint: 'Abre la app móvil cerca del reporte con GPS; el creador no recibe el push',
    });
    return;
  }

  const typeLabel = INCIDENT_LABELS[input.type];
  const snippet = input.description.trim().slice(0, 80) || typeLabel;

  const result = await sendFcmToTokens(tokens, {
    title: `Validar reporte · ${typeLabel}`,
    body: `${snippet} — ¿Está cerca? Ayuda a confirmarlo.`,
    data: {
      incident_id: input.incidentId,
      action: 'validate',
      type: input.type,
    },
  });

  console.info('[push] nearby validation', {
    incidentId: input.incidentId,
    type: input.type,
    tokens: tokens.length,
    ...result,
  });
}

/** Push de SOS (reloj o pulsera) a los demás dispositivos. El autor no recibe el aviso. */
export async function dispatchSosPush(input: PushIncidentInput): Promise<void> {
  if (!isFcmConfigured()) {
    console.warn('[push] FCM no configurado en Railway — omitiendo push SOS');
    return;
  }
  if (input.type !== 'panico') return;

  const admin = createAdminClient();
  const { data, error } = await admin.from('device_tokens').select('token, user_id');

  if (error) {
    console.error('[push] device_tokens sos', error.message);
    return;
  }

  const rows = (data ?? []) as { token: string; user_id: string }[];
  const tokens = rows
    .filter((row) => row.token && (!input.createdBy || row.user_id !== input.createdBy))
    .map((row) => row.token);

  if (tokens.length === 0) {
    console.warn('[push] SOS sin otros dispositivos', { incidentId: input.incidentId });
    return;
  }

  const typeLabel = INCIDENT_LABELS[input.type];
  const snippet = input.description.trim().slice(0, 80) || typeLabel;
  const result = await sendFcmToTokens(tokens, {
    title: `Emergencia · ${typeLabel}`,
    body: snippet,
    data: {
      incident_id: input.incidentId,
      action: 'sos',
      type: input.type,
    },
  });

  console.info('[push] sos broadcast', {
    incidentId: input.incidentId,
    tokens: tokens.length,
    ...result,
  });
}

/** Push cuando un reporte alcanza 3 validaciones: a todos los teléfonos y a los relojes cercanos. */
export async function dispatchVerifiedPush(input: PushIncidentInput): Promise<void> {
  await Promise.all([
    dispatchVerifiedPhonePush(input).catch((e) => console.error('[push/verified]', e)),
    dispatchWatchValidatedPush(input).catch((e) => console.error('[push/watch/verified]', e)),
  ]);
}

async function dispatchVerifiedPhonePush(input: PushIncidentInput): Promise<void> {
  if (!isFcmConfigured()) return;

  const admin = createAdminClient();
  const { data, error } = await admin.from('device_tokens').select('token');

  if (error) {
    console.error('[push] device_tokens', error.message);
    return;
  }

  const tokens = (data ?? []).map((r) => r.token as string).filter(Boolean);
  if (tokens.length === 0) return;

  const typeLabel = INCIDENT_LABELS[input.type];
  const snippet = input.description.trim().slice(0, 80) || typeLabel;

  const result = await sendFcmToTokens(tokens, {
    title: `Alerta verificada · ${typeLabel}`,
    body: `La comunidad confirmó: "${snippet}"`,
    data: {
      incident_id: input.incidentId,
      action: 'verified',
      type: input.type,
    },
  });

  console.info('[push] verified broadcast', {
    incidentId: input.incidentId,
    tokens: tokens.length,
    ...result,
  });
}
