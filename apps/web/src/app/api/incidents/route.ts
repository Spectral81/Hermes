import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { dispatchIncidentAlerts } from '@/lib/notifications/dispatch-alert';
import { RATE_RULES, enforceRateLimits, getClientIp } from '@/lib/security/rate-limit';
import { forbidden, getProfileRole, serverError, unauthorized } from '@/lib/security/http';
import { parseCreateIncident } from '@/lib/security/validation';
import { getRequestUser } from '@/lib/supabase/request-auth';

function normalizeIncident(raw: Record<string, unknown>) {
  return {
    id: String(raw.id),
    type: raw.type,
    category: raw.category ?? null,
    severity: raw.severity ?? null,
    description: String(raw.description ?? ''),
    lat: Number(raw.lat),
    lng: Number(raw.lng),
    status: raw.status ?? 'activo',
    likes_count: Number(raw.likes_count ?? 0),
    created_at: String(raw.created_at ?? new Date().toISOString()),
    created_by: String(raw.created_by),
    author_nombre: (raw.author_nombre as string | null) ?? null,
    liked_by_me: Boolean(raw.liked_by_me),
  };
}

async function listIncidentsFromDb(viewerUserId: string) {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('incidents')
    .select(
      'id, type, category, severity, description, lat, lng, status, likes_count, created_at, created_by',
    )
    // Mapa / alertas activas: no mostrar resueltos ni rechazados
    .not('status', 'in', '(cerrado,rechazado)')
    .order('created_at', { ascending: false })
    .limit(500);

  if (error) throw new Error(error.message);

  const rows = (data ?? []) as Record<string, unknown>[];
  const authorIds = [...new Set(rows.map((r) => String(r.created_by)).filter(Boolean))];
  const incidentIds = rows.map((r) => String(r.id)).filter(Boolean);

  const namesById = new Map<string, string>();
  if (authorIds.length > 0) {
    const { data: profiles } = await admin.from('profiles').select('id, nombre').in('id', authorIds);
    for (const profile of profiles ?? []) {
      namesById.set(String(profile.id), profile.nombre);
    }
  }

  const likedSet = new Set<string>();
  if (incidentIds.length > 0) {
    const { data: votes } = await admin
      .from('incident_votes')
      .select('incident_id')
      .eq('user_id', viewerUserId)
      .in('incident_id', incidentIds);
    for (const vote of votes ?? []) {
      likedSet.add(String(vote.incident_id));
    }
  }

  return rows.map((row) =>
    normalizeIncident({
      ...row,
      author_nombre: namesById.get(String(row.created_by)) ?? null,
      liked_by_me: likedSet.has(String(row.id)),
    }),
  );
}

export async function GET(request: Request) {
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const role = await getProfileRole(user.id);
    if (!role) return forbidden('Tu cuenta no está activa.');

    const incidents = await listIncidentsFromDb(user.id);
    return NextResponse.json(incidents);
  } catch (e) {
    return serverError('incidents:list', e, 'No se pudieron cargar los reportes.');
  }
}

export async function POST(request: Request) {
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const limited = enforceRateLimits([
      { rule: RATE_RULES.incidentCreateUser, identifier: user.id },
      { rule: RATE_RULES.incidentCreateIp, identifier: getClientIp(request) },
    ]);
    if (limited) return limited;

    const role = await getProfileRole(user.id);
    if (!role) return forbidden('Tu cuenta no está activa.');

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
    }

    const parsed = parseCreateIncident(body);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    const input = parsed.value;

    const admin = createAdminClient();
    const { data, error } = await admin
      .from('incidents')
      .insert({
        type: input.type,
        description: input.description,
        lat: input.lat,
        lng: input.lng,
        category: input.category ?? null,
        severity: input.severity ?? null,
        created_by: user.id,
        status: 'activo',
        notified_at: new Date().toISOString(),
      })
      .select('*')
      .single();

    if (error) {
      if (/límite de reportes/i.test(error.message)) {
        return NextResponse.json({ error: error.message }, { status: 429 });
      }
      return serverError('incidents:create', error, 'No se pudo crear el reporte.');
    }

    const { data: author } = await admin
      .from('profiles')
      .select('nombre')
      .eq('id', user.id)
      .maybeSingle();

    const incident = normalizeIncident({
      ...(data as Record<string, unknown>),
      author_nombre: author?.nombre ?? null,
    });

    console.info('[dispatch] incident created', {
      incidentId: incident.id,
      type: input.type,
      createdBy: user.id,
    });

    void dispatchIncidentAlerts({
      incidentId: incident.id,
      type: input.type,
      description: input.description,
      lat: input.lat,
      lng: input.lng,
      createdBy: user.id,
    }).catch((err) => console.error('[dispatchIncidentAlerts]', err));

    return NextResponse.json(incident);
  } catch (e) {
    return serverError('incidents:create', e, 'No se pudo crear el reporte.');
  }
}
