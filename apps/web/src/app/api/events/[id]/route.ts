import { NextResponse } from 'next/server';
import {
  forbidden,
  getProfileRole,
  requireAdminGeneral,
  serverError,
  unauthorized,
} from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits } from '@/lib/security/rate-limit';
import { isUuid, sanitizeText } from '@/lib/security/validation';
import type { CreateVendorApplicationInput, VendorCategory } from '@uteq/shared';
import { createAdminClient } from '@/lib/supabase/admin';
import { getRequestUser } from '@/lib/supabase/request-auth';

const ALLOWED_EVENT_STATUS = new Set(['abierto', 'cerrado']);
const ALLOWED_CATEGORIES = new Set<VendorCategory>([
  'comida',
  'snacks',
  'bebidas',
  'postres',
  'otro',
]);
const MAX_BUSINESS_NAME = 120;
const MAX_GROUP_NAME = 120;
const MAX_WHAT_THEY_SELL = 500;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'Evento inválido' }, { status: 400 });
  }
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const role = await getProfileRole(user.id);
    if (!role) return forbidden('Tu cuenta no está activa.');
    const isAdmin = role === 'admin_general';

    const admin = createAdminClient();
    const { data: event, error } = await admin.from('campus_events').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!event) return NextResponse.json({ error: 'Evento no encontrado' }, { status: 404 });

    let appsQuery = admin
      .from('event_vendor_applications')
      .select('*')
      .eq('event_id', id)
      .order('created_at', { ascending: false });

    if (!isAdmin) {
      appsQuery = appsQuery.or(`status.eq.aceptado,user_id.eq.${user.id}`);
    }

    const { data: apps } = await appsQuery;
    const rows = apps ?? [];

    const names = new Map<string, string>();
    const nameUserIds = isAdmin
      ? [...new Set(rows.map((a) => a.user_id as string))]
      : rows.some((a) => a.user_id === user.id)
        ? [user.id]
        : [];

    if (nameUserIds.length) {
      const { data: profiles } = await admin
        .from('profiles')
        .select('id, nombre, apellidos')
        .in('id', nameUserIds);
      for (const p of profiles ?? []) {
        names.set(p.id, `${p.nombre} ${p.apellidos}`.trim());
      }
    }

    const mine = rows.find((a) => a.user_id === user.id);
    const myApplication = mine
      ? {
          ...mine,
          author_nombre: names.get(mine.user_id as string) ?? null,
        }
      : null;

    const visibleApplications = rows
      .filter((a) => isAdmin || a.status === 'aceptado')
      .map((a) => ({
        ...a,
        author_nombre:
          isAdmin || a.user_id === user.id
            ? (names.get(a.user_id as string) ?? null)
            : null,
      }));

    return NextResponse.json({
      event,
      applications: visibleApplications,
      my_application: myApplication,
    });
  } catch (e) {
    return serverError('events/id', e, 'Error al cargar evento.');
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'Evento inválido' }, { status: 400 });
  }
  try {
    const auth = await requireAdminGeneral(request);
    if (auth instanceof NextResponse) return auth;

    const limited = enforceRateLimits([
      { rule: RATE_RULES.eventsWriteUser, identifier: auth.user.id },
    ]);
    if (limited) return limited;

    let body: { status?: string };
    try {
      body = (await request.json()) as { status?: string };
    } catch {
      return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
    }
    if (!body.status || !ALLOWED_EVENT_STATUS.has(body.status)) {
      return NextResponse.json({ error: 'status inválido' }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from('campus_events')
      .update({ status: body.status, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();

    if (error) return serverError('events/id', error);
    return NextResponse.json(data);
  } catch (e) {
    return serverError('events/id', e, 'Error al actualizar.');
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'Evento inválido' }, { status: 400 });
  }
  try {
    const user = await getRequestUser(request);
    if (!user) return unauthorized();

    const role = await getProfileRole(user.id);
    if (!role) return forbidden('Tu cuenta no está activa.');

    const limited = enforceRateLimits([
      { rule: RATE_RULES.eventsWriteUser, identifier: user.id },
    ]);
    if (limited) return limited;

    let body: CreateVendorApplicationInput;
    try {
      body = (await request.json()) as CreateVendorApplicationInput;
    } catch {
      return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
    }

    const businessName =
      typeof body.business_name === 'string' ? sanitizeText(body.business_name) : '';
    const groupName = typeof body.group_name === 'string' ? sanitizeText(body.group_name) : '';
    const whatTheySell =
      typeof body.what_they_sell === 'string' ? sanitizeText(body.what_they_sell) : '';
    const category = body.category;

    if (!businessName || !whatTheySell || !category || !ALLOWED_CATEGORIES.has(category)) {
      return NextResponse.json({ error: 'Completa el formulario con datos válidos' }, { status: 400 });
    }
    if (
      businessName.length > MAX_BUSINESS_NAME ||
      groupName.length > MAX_GROUP_NAME ||
      whatTheySell.length > MAX_WHAT_THEY_SELL
    ) {
      return NextResponse.json(
        { error: 'Uno o más campos exceden la longitud máxima permitida' },
        { status: 400 },
      );
    }

    const admin = createAdminClient();
    const { data: event } = await admin.from('campus_events').select('*').eq('id', id).maybeSingle();
    if (!event) return NextResponse.json({ error: 'Evento no encontrado' }, { status: 404 });
    if (event.status !== 'abierto') {
      return NextResponse.json({ error: 'El evento está cerrado' }, { status: 400 });
    }

    const { count } = await admin
      .from('event_vendor_applications')
      .select('*', { count: 'exact', head: true })
      .eq('event_id', id)
      .eq('status', 'aceptado');

    if ((count ?? 0) >= (event.max_vendors as number)) {
      return NextResponse.json({ error: 'Ya no hay cupo de puestos' }, { status: 400 });
    }

    const { data: existing } = await admin
      .from('event_vendor_applications')
      .select('id, status')
      .eq('event_id', id)
      .eq('user_id', user.id)
      .maybeSingle();

    if (existing) {
      const statusLabel =
        existing.status === 'aceptado'
          ? 'aceptada'
          : existing.status === 'pendiente'
            ? 'pendiente de revisión'
            : 'registrada';
      return NextResponse.json(
        { error: `Ya tienes una solicitud ${statusLabel} para este evento.` },
        { status: 409 },
      );
    }

    const { data, error } = await admin
      .from('event_vendor_applications')
      .insert({
        event_id: id,
        user_id: user.id,
        business_name: businessName,
        group_name: groupName,
        what_they_sell: whatTheySell,
        category,
        status: 'pendiente',
      })
      .select('*')
      .single();

    if (error) return serverError('events/id', error);
    return NextResponse.json(data);
  } catch (e) {
    return serverError('events/id', e, 'Error al postular.');
  }
}
