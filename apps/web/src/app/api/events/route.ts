import { NextResponse } from 'next/server';
import {
  forbidden,
  getProfileRole,
  requireAdminGeneral,
  serverError,
  unauthorized,
} from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits } from '@/lib/security/rate-limit';
import { sanitizeText } from '@/lib/security/validation';
import type { CreateCampusEventInput } from '@uteq/shared';
import { dispatchEventCreatedPush } from '@/lib/notifications/dispatch-event';
import { createAdminClient } from '@/lib/supabase/admin';
import { getRequestUser } from '@/lib/supabase/request-auth';

const MAX_EVENT_TITLE = 160;
const MAX_EVENT_DESCRIPTION = 2000;
const MAX_EVENT_LOCATION = 160;
const MAX_VENDORS_LIMIT = 500;

export async function GET(request: Request) {
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const role = await getProfileRole(user.id);
    if (!role) return forbidden('Tu cuenta no está activa.');
    const isAdmin = role === 'admin_general';

    const admin = createAdminClient();
    const { data: events, error } = await admin
      .from('campus_events')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) throw new Error(error.message);

    const ids = (events ?? []).map((e) => e.id as string);
    const counts = new Map<string, { accepted: number; pending: number }>();
    if (ids.length) {
      let appsQuery = admin
        .from('event_vendor_applications')
        .select('event_id, status')
        .in('event_id', ids);
      if (!isAdmin) {
        appsQuery = appsQuery.eq('status', 'aceptado');
      }
      const { data: apps } = await appsQuery;
      for (const a of apps ?? []) {
        const cur = counts.get(a.event_id as string) ?? { accepted: 0, pending: 0 };
        if (a.status === 'aceptado') cur.accepted += 1;
        if (isAdmin && a.status === 'pendiente') cur.pending += 1;
        counts.set(a.event_id as string, cur);
      }
    }

    const list = (events ?? []).map((e) => {
      const c = counts.get(e.id as string) ?? { accepted: 0, pending: 0 };
      return {
        ...e,
        accepted_count: c.accepted,
        pending_count: isAdmin ? c.pending : 0,
      };
    });

    return NextResponse.json(list);
  } catch (e) {
    return serverError('events', e, 'Error al cargar eventos.');
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAdminGeneral(request);
    if (auth instanceof NextResponse) return auth;
    const { user } = auth;

    const limited = enforceRateLimits([
      { rule: RATE_RULES.eventsWriteUser, identifier: user.id },
    ]);
    if (limited) return limited;

    let body: CreateCampusEventInput;
    try {
      body = (await request.json()) as CreateCampusEventInput;
    } catch {
      return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
    }

    const title = typeof body.title === 'string' ? sanitizeText(body.title) : '';
    const description = typeof body.description === 'string' ? sanitizeText(body.description) : '';
    const locationLabel =
      typeof body.location_label === 'string' ? sanitizeText(body.location_label) : '';
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    const maxVendors = Number(body.max_vendors);

    if (!title || title.length > MAX_EVENT_TITLE) {
      return NextResponse.json(
        { error: `El título es obligatorio (máx. ${MAX_EVENT_TITLE} caracteres)` },
        { status: 400 },
      );
    }
    if (description.length > MAX_EVENT_DESCRIPTION) {
      return NextResponse.json(
        { error: `La descripción no puede superar ${MAX_EVENT_DESCRIPTION} caracteres` },
        { status: 400 },
      );
    }
    if (locationLabel.length > MAX_EVENT_LOCATION) {
      return NextResponse.json(
        { error: `El lugar no puede superar ${MAX_EVENT_LOCATION} caracteres` },
        { status: 400 },
      );
    }
    if (
      !Number.isFinite(lat) ||
      lat < -90 ||
      lat > 90 ||
      !Number.isFinite(lng) ||
      lng < -180 ||
      lng > 180
    ) {
      return NextResponse.json({ error: 'Ubicación inválida' }, { status: 400 });
    }
    if (!Number.isInteger(maxVendors) || maxVendors < 1 || maxVendors > MAX_VENDORS_LIMIT) {
      return NextResponse.json(
        { error: `El cupo debe ser un entero entre 1 y ${MAX_VENDORS_LIMIT}` },
        { status: 400 },
      );
    }
    if (!body.starts_at?.trim()) {
      return NextResponse.json({ error: 'Indica la fecha de inicio' }, { status: 400 });
    }
    if (!body.ends_at?.trim()) {
      return NextResponse.json({ error: 'Indica la fecha de fin' }, { status: 400 });
    }
    const startsMs = new Date(body.starts_at).getTime();
    const endsMs = new Date(body.ends_at).getTime();
    if (Number.isNaN(startsMs) || Number.isNaN(endsMs)) {
      return NextResponse.json({ error: 'Fechas inválidas' }, { status: 400 });
    }
    if (endsMs <= startsMs) {
      return NextResponse.json(
        { error: 'La fecha de fin debe ser posterior al inicio' },
        { status: 400 },
      );
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from('campus_events')
      .insert({
        title,
        description,
        lat,
        lng,
        location_label: locationLabel,
        max_vendors: maxVendors,
        starts_at: new Date(startsMs).toISOString(),
        ends_at: new Date(endsMs).toISOString(),
        created_by: user.id,
        status: 'abierto',
      })
      .select('*')
      .single();

    if (error) return serverError('events', error);

    void dispatchEventCreatedPush({
      eventId: data.id,
      title: data.title,
      locationLabel: data.location_label,
    }).catch((err) => console.error('[dispatchEventCreatedPush]', err));

    return NextResponse.json(data);
  } catch (e) {
    return serverError('events', e, 'Error al crear evento.');
  }
}
