import { NextResponse } from 'next/server';
import { serverError } from '@/lib/security/http';
import { RATE_RULES, enforceRateLimits } from '@/lib/security/rate-limit';
import { authenticateWatch } from '@/lib/watch/device';
import { collectWatchAlerts, parseCoords, parseSince } from '@/lib/watch/alerts';

/**
 * Novedades para el reloj (reportes cercanos, confirmados y eventos abiertos).
 * Header: Authorization: Bearer <device_id>.<secret>
 * Query: since (ISO, devuelto antes como server_time), lat, lng.
 * Sin `since` solo devuelve server_time para inicializar el cursor del reloj.
 */
export async function GET(request: Request) {
  try {
    const auth = await authenticateWatch(request);
    if (auth instanceof NextResponse) return auth;

    const limitedDevice = enforceRateLimits([
      { rule: RATE_RULES.watchAlertsDevice, identifier: auth.device.id },
    ]);
    if (limitedDevice) return limitedDevice;

    const { searchParams } = new URL(request.url);
    const now = Date.now();
    const since = parseSince(searchParams.get('since'), now);
    const coords = parseCoords(searchParams.get('lat'), searchParams.get('lng'));

    const alerts = await collectWatchAlerts({
      userId: auth.device.user_id,
      since,
      lat: coords.lat,
      lng: coords.lng,
    });

    return NextResponse.json({
      server_time: new Date(now).toISOString(),
      location_approx: coords.approx,
      alerts,
    });
  } catch (e) {
    return serverError('watch:alerts', e, 'No se pudieron consultar las alertas.');
  }
}
