import { INCIDENT_MAX_AGE_HOURS, INCIDENT_NEARBY_RADIUS_M } from '@uteq/shared';

/** Distancia en metros entre dos puntos (fórmula de Haversine). */
export function distanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function isRecentIso(iso: string, maxAgeHours = INCIDENT_MAX_AGE_HOURS): boolean {
  const created = new Date(iso);
  if (Number.isNaN(created.getTime())) return true;
  const diffMs = Date.now() - created.getTime();
  return diffMs < maxAgeHours * 60 * 60 * 1000;
}

/** Alertas recientes y cercanas, ordenadas por más recientes primero. */
export function filterNearbyRecentIncidents<T extends { lat: number; lng: number; created_at: string }>(
  items: T[],
  user: { lat: number; lng: number } | null,
  options?: { maxAgeHours?: number; radiusM?: number },
): (T & { distanceM: number })[] {
  const maxAgeHours = options?.maxAgeHours ?? INCIDENT_MAX_AGE_HOURS;
  const radiusM = options?.radiusM ?? INCIDENT_NEARBY_RADIUS_M;

  const recent = items.filter((i) => isRecentIso(i.created_at, maxAgeHours));

  const withDistance = recent.map((i) => ({
    ...i,
    distanceM: user
      ? distanceMeters(user.lat, user.lng, i.lat, i.lng)
      : Number.POSITIVE_INFINITY,
  }));

  const nearby = user
    ? withDistance.filter((i) => i.distanceM <= radiusM)
    : withDistance;

  return nearby.sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
}

/** Radio (m) dentro del cual las alertas se agrupan en un solo icono. */
export const CLUSTER_RADIUS_M = 100;

/** Prioridad al elegir el color/icono de un grupo (mayor = más grave). */
const CLUSTER_TYPE_PRIORITY: Record<string, number> = {
  panico: 4,
  robo: 3,
  accidente: 2,
  infraestructura: 1,
};

export interface IncidentCluster<T> {
  /** Centro del grupo. */
  lat: number;
  lng: number;
  /** Radio del círculo en metros (cubre todas las alertas del grupo). */
  radiusM: number;
  /** Tipo más grave del grupo (define color e icono). */
  topType: string;
  items: T[];
}

/**
 * Agrupa alertas cercanas: las más graves son semilla y atraen a las que
 * estén a menos de `CLUSTER_RADIUS_M`. Un grupo de 1 es una alerta suelta.
 */
export function clusterIncidents<T extends { type: string; lat: number; lng: number; created_at: string }>(
  items: T[],
  clusterRadiusM = CLUSTER_RADIUS_M,
): IncidentCluster<T>[] {
  const sorted = [...items].sort((a, b) => {
    const p = (CLUSTER_TYPE_PRIORITY[b.type] ?? 0) - (CLUSTER_TYPE_PRIORITY[a.type] ?? 0);
    if (p !== 0) return p;
    return b.created_at.localeCompare(a.created_at);
  });

  const used = new Set<T>();
  const clusters: IncidentCluster<T>[] = [];

  for (const seed of sorted) {
    if (used.has(seed)) continue;
    const members = sorted.filter(
      (o) => !used.has(o) && distanceMeters(seed.lat, seed.lng, o.lat, o.lng) <= clusterRadiusM,
    );
    members.forEach((m) => used.add(m));

    const lat = members.reduce((s, m) => s + m.lat, 0) / members.length;
    const lng = members.reduce((s, m) => s + m.lng, 0) / members.length;
    const farthest = members.reduce((max, m) => Math.max(max, distanceMeters(lat, lng, m.lat, m.lng)), 0);

    clusters.push({
      lat,
      lng,
      radiusM: members.length > 1 ? Math.max(50, farthest + 25) : 0,
      topType: seed.type,
      items: members.sort((a, b) => b.created_at.localeCompare(a.created_at)),
    });
  }
  return clusters;
}
