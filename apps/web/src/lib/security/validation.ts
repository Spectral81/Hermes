import type { CreateIncidentInput } from '@uteq/shared';

const INCIDENT_TYPES = ['robo', 'accidente', 'infraestructura', 'panico'] as const;
const INFRA_CATEGORIES = ['agua', 'electricidad', 'internet', 'instalaciones', 'equipamiento'] as const;
const SEVERITIES = ['leve', 'moderado', 'grave'] as const;

export const MAX_INCIDENT_DESCRIPTION = 1000;

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

/** Quita caracteres de control (incluye saltos raros) pero conserva saltos de línea normales. */
export function sanitizeText(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

export function parseCreateIncident(
  body: unknown,
): { ok: true; value: CreateIncidentInput } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Datos inválidos.' };
  const raw = body as Record<string, unknown>;

  const type = oneOf(raw.type, INCIDENT_TYPES);
  if (!type) return { ok: false, error: 'Tipo de reporte inválido.' };

  const lat = typeof raw.lat === 'number' ? raw.lat : Number(raw.lat);
  const lng = typeof raw.lng === 'number' ? raw.lng : Number(raw.lng);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return { ok: false, error: 'Ubicación inválida.' };
  }

  const descriptionRaw = raw.description == null ? '' : raw.description;
  if (typeof descriptionRaw !== 'string') return { ok: false, error: 'Descripción inválida.' };
  const description = sanitizeText(descriptionRaw);
  if (description.length > MAX_INCIDENT_DESCRIPTION) {
    return {
      ok: false,
      error: `La descripción no puede superar ${MAX_INCIDENT_DESCRIPTION} caracteres.`,
    };
  }

  const category = raw.category ? oneOf(raw.category, INFRA_CATEGORIES) : null;
  if (raw.category && !category) return { ok: false, error: 'Categoría inválida.' };

  const severity = raw.severity ? oneOf(raw.severity, SEVERITIES) : null;
  if (raw.severity && !severity) return { ok: false, error: 'Gravedad inválida.' };

  return { ok: true, value: { type, description, lat, lng, category, severity } };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}
