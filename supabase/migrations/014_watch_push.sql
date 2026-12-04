-- HERMES-003: notificaciones push al reloj (Wear OS).
-- El reloj registra su propio token FCM y, opcionalmente, su última posición conocida.
-- Solo el backend (service_role) lee/escribe estas columnas.

ALTER TABLE public.watch_devices
  ADD COLUMN IF NOT EXISTS fcm_token TEXT,
  ADD COLUMN IF NOT EXISTS fcm_token_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS location_updated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS watch_devices_fcm_idx
  ON public.watch_devices(user_id) WHERE status = 'active' AND fcm_token IS NOT NULL;

CREATE OR REPLACE FUNCTION public.haversine_m(
  lat1 DOUBLE PRECISION,
  lng1 DOUBLE PRECISION,
  lat2 DOUBLE PRECISION,
  lng2 DOUBLE PRECISION
)
RETURNS DOUBLE PRECISION
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN lat1 IS NULL OR lng1 IS NULL OR lat2 IS NULL OR lng2 IS NULL THEN NULL
    ELSE 6371000 * acos(
      LEAST(1, GREATEST(-1,
        cos(radians(lat1)) * cos(radians(lat2)) * cos(radians(lng2) - radians(lng1)) +
        sin(radians(lat1)) * sin(radians(lat2))
      ))
    )
  END;
$$;

-- Relojes activos "cerca" de un punto: cuenta la posición del propio reloj o,
-- si el dueño tiene el teléfono cerca (device_tokens), la del teléfono.
CREATE OR REPLACE FUNCTION public.nearby_watch_tokens(
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION,
  p_radius_m DOUBLE PRECISION DEFAULT 1500
)
RETURNS TABLE (device_id UUID, user_id UUID, fcm_token TEXT, distance_m DOUBLE PRECISION)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT w.id, w.user_id, w.fcm_token, d.distance_m
  FROM public.watch_devices w
  CROSS JOIN LATERAL (
    SELECT LEAST(
      public.haversine_m(p_lat, p_lng, w.lat, w.lng),
      (
        SELECT MIN(public.haversine_m(p_lat, p_lng, t.lat, t.lng))
        FROM public.device_tokens t
        WHERE t.user_id = w.user_id
      )
    ) AS distance_m
  ) d
  WHERE w.status = 'active'
    AND w.fcm_token IS NOT NULL
    AND d.distance_m IS NOT NULL
    AND d.distance_m <= p_radius_m
  ORDER BY d.distance_m ASC
  LIMIT 500;
$$;

REVOKE ALL ON FUNCTION public.nearby_watch_tokens(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.nearby_watch_tokens(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION)
  TO service_role;
