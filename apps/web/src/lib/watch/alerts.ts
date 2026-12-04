import {
  INCIDENT_LABELS,
  INCIDENT_NEARBY_RADIUS_M,
  type IncidentType,
} from '@uteq/shared';
import { createAdminClient } from '@/lib/supabase/admin';
import { distanceMeters, formatDistance } from '@/lib/geo';
import { CAMPUS_FALLBACK } from '@/lib/watch/device';

export type WatchAlertKind = 'nearby' | 'verified' | 'event';

export interface WatchAlert {
  id: string;
  kind: WatchAlertKind;
  title: string;
  body: string;
  type?: IncidentType;
  distance_m?: number;
  created_at: string;
}

/** Si el reloj estuvo mucho tiempo sin conexión no se le entrega todo el historial. */
const MAX_LOOKBACK_MS = 30 * 60_000;
const MAX_ALERTS = 10;
const QUERY_LIMIT = 30;

const CAUTION_TEXT: Record<IncidentType, string> = {
  robo: 'Ten cuidado: hubo un robo cerca de ti.',
  accidente: 'Ten cuidado: pasó un accidente cerca de ti.',
  infraestructura: 'Ojo: hay una falla de infraestructura cerca de ti.',
  panico: 'Ten cuidado: alguien pidió ayuda (SOS) cerca de ti.',
};

const CAUTION_TITLE: Record<IncidentType, string> = {
  robo: 'Robo cerca',
  accidente: 'Accidente cerca',
  infraestructura: 'Infraestructura cerca',
  panico: 'SOS cerca',
};

interface IncidentRow {
  id: string;
  type: IncidentType;
  description: string | null;
  lat: number;
  lng: number;
  status: string;
  created_by: string;
  created_at: string;
  verified_at: string | null;
}

interface EventRow {
  id: string;
  title: string;
  location_label: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export function parseSince(raw: string | null, now: number): Date | null {
  if (!raw) return null;
  const ms = new Date(raw).getTime();
  if (!Number.isFinite(ms)) return null;
  return new Date(Math.min(now, Math.max(ms, now - MAX_LOOKBACK_MS)));
}

export function parseCoords(
  latRaw: string | null,
  lngRaw: string | null,
): { lat: number; lng: number; approx: boolean } {
  const lat = latRaw === null || latRaw === '' ? NaN : Number(latRaw);
  const lng = lngRaw === null || lngRaw === '' ? NaN : Number(lngRaw);
  const valid =
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0);
  return valid ? { lat, lng, approx: false } : { ...CAMPUS_FALLBACK, approx: true };
}

function snippet(description: string | null, fallback: string): string {
  const text = (description ?? '').trim().replace(/\s+/g, ' ');
  return text ? text.slice(0, 80) : fallback;
}

/**
 * Novedades para un reloj desde `since`: reportes nuevos cerca, reportes confirmados
 * y eventos abiertos. Con `since` nulo solo se inicializa el cursor (no devuelve historial).
 */
export async function collectWatchAlerts(input: {
  userId: string;
  since: Date | null;
  lat: number;
  lng: number;
}): Promise<WatchAlert[]> {
  if (!input.since) return [];

  const admin = createAdminClient();
  const sinceIso = input.since.toISOString();
  const alerts: WatchAlert[] = [];

  const incidentColumns = 'id, type, description, lat, lng, status, created_by, created_at, verified_at';
  const eventColumns = 'id, title, location_label, status, created_at, updated_at';

  // Dos consultas: un .or() con la fecha ISO falla en PostgREST (el punto de los
  // milisegundos rompe el filtro) y el reloj se queda sin el evento.
  const [created, verified, createdEvents, updatedEvents] = await Promise.all([
    admin
      .from('incidents')
      .select(incidentColumns)
      .gt('created_at', sinceIso)
      .neq('status', 'rechazado')
      .order('created_at', { ascending: false })
      .limit(QUERY_LIMIT),
    admin
      .from('incidents')
      .select(incidentColumns)
      .gt('verified_at', sinceIso)
      .neq('status', 'rechazado')
      .order('verified_at', { ascending: false })
      .limit(QUERY_LIMIT),
    admin
      .from('campus_events')
      .select(eventColumns)
      .eq('status', 'abierto')
      .gt('created_at', sinceIso)
      .order('created_at', { ascending: false })
      .limit(QUERY_LIMIT),
    admin
      .from('campus_events')
      .select(eventColumns)
      .eq('status', 'abierto')
      .gt('updated_at', sinceIso)
      .order('updated_at', { ascending: false })
      .limit(QUERY_LIMIT),
  ]);

  if (created.error) throw new Error(created.error.message);
  if (verified.error) throw new Error(verified.error.message);
  if (createdEvents.error) throw new Error(createdEvents.error.message);
  if (updatedEvents.error) throw new Error(updatedEvents.error.message);

  const eventsById = new Map<string, EventRow>();
  for (const row of [...(createdEvents.data ?? []), ...(updatedEvents.data ?? [])] as EventRow[]) {
    if (row.status === 'abierto') eventsById.set(row.id, row);
  }
  const events = { data: [...eventsById.values()] };

  for (const row of (created.data ?? []) as IncidentRow[]) {
    if (row.created_by === input.userId) continue;
    const distance = distanceMeters(input.lat, input.lng, row.lat, row.lng);
    if (distance > INCIDENT_NEARBY_RADIUS_M) continue;
    alerts.push({
      id: `nearby:${row.id}`,
      kind: 'nearby',
      type: row.type,
      title: CAUTION_TITLE[row.type],
      body: `${CAUTION_TEXT[row.type]} (a ${formatDistance(distance)})`,
      distance_m: Math.round(distance),
      created_at: row.created_at,
    });
  }

  for (const row of (verified.data ?? []) as IncidentRow[]) {
    const label = INCIDENT_LABELS[row.type];
    const detail = snippet(row.description, label);
    if (row.created_by === input.userId) {
      alerts.push({
        id: `verified:${row.id}`,
        kind: 'verified',
        type: row.type,
        title: 'Tu reporte fue confirmado',
        body: `La comunidad confirmó tu reporte de ${label.toLowerCase()}.`,
        created_at: row.verified_at ?? row.created_at,
      });
      continue;
    }
    const distance = distanceMeters(input.lat, input.lng, row.lat, row.lng);
    if (distance > INCIDENT_NEARBY_RADIUS_M) continue;
    alerts.push({
      id: `verified:${row.id}`,
      kind: 'verified',
      type: row.type,
      title: `${label} confirmado`,
      body: `Alerta confirmada a ${formatDistance(distance)}: ${detail}`,
      distance_m: Math.round(distance),
      created_at: row.verified_at ?? row.created_at,
    });
  }

  for (const row of events.data) {
    const isNew = row.created_at > sinceIso;
    alerts.push({
      id: `event:${row.id}:${row.updated_at}`,
      kind: 'event',
      title: isNew ? 'Nuevo evento' : 'Evento abierto',
      body: row.location_label?.trim() ? `${row.title} · ${row.location_label.trim()}` : row.title,
      created_at: row.updated_at,
    });
  }

  alerts.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return alerts.slice(0, MAX_ALERTS);
}
