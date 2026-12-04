-- HERMES-003: endurecimiento adicional de RLS, RPCs y validaciones en BD.
-- Ejecutar en Supabase -> SQL Editor después de 012_security_hardening.sql y 013_watch_devices.sql.
-- Es idempotente.

-- ---------------------------------------------------------------------------
-- 1) event_vendor_applications: impedir auto-aprobación (status = 'aceptado')
--    y exigir perfil activo + evento abierto en inserts directos vía PostgREST.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "apps_insert_own" ON public.event_vendor_applications;
CREATE POLICY "apps_insert_own"
  ON public.event_vendor_applications FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND status = 'pendiente'
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.active = true
    )
    AND EXISTS (
      SELECT 1 FROM public.campus_events e
      WHERE e.id = event_id AND e.status = 'abierto'
    )
  );

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campus_events_title_len') THEN
    ALTER TABLE public.campus_events
      ADD CONSTRAINT campus_events_title_len CHECK (char_length(title) BETWEEN 1 AND 160) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campus_events_desc_len') THEN
    ALTER TABLE public.campus_events
      ADD CONSTRAINT campus_events_desc_len CHECK (char_length(description) <= 2000) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campus_events_location_len') THEN
    ALTER TABLE public.campus_events
      ADD CONSTRAINT campus_events_location_len CHECK (char_length(location_label) <= 160) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campus_events_coords_range') THEN
    ALTER TABLE public.campus_events
      ADD CONSTRAINT campus_events_coords_range
      CHECK (lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campus_events_max_vendors_cap') THEN
    ALTER TABLE public.campus_events
      ADD CONSTRAINT campus_events_max_vendors_cap CHECK (max_vendors BETWEEN 1 AND 500) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_apps_business_len') THEN
    ALTER TABLE public.event_vendor_applications
      ADD CONSTRAINT event_apps_business_len CHECK (char_length(business_name) BETWEEN 1 AND 120) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_apps_group_len') THEN
    ALTER TABLE public.event_vendor_applications
      ADD CONSTRAINT event_apps_group_len CHECK (char_length(group_name) <= 120) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_apps_sell_len') THEN
    ALTER TABLE public.event_vendor_applications
      ADD CONSTRAINT event_apps_sell_len CHECK (char_length(what_they_sell) BETWEEN 1 AND 500) NOT VALID;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2) set_incident_status: exigir cuenta activa (active = true).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_incident_status(
  p_incident_id UUID,
  p_status TEXT
)
RETURNS public.incidents
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
  my_role TEXT;
  inc public.incidents;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  IF p_status NOT IN ('activo', 'en_proceso', 'cerrado', 'rechazado') THEN
    RAISE EXCEPTION 'Estado inválido: %', p_status;
  END IF;

  SELECT role INTO my_role
  FROM public.profiles
  WHERE id = uid AND active = true;

  IF my_role IS NULL THEN
    RAISE EXCEPTION 'Cuenta no activa o perfil no encontrado' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO inc FROM public.incidents WHERE id = p_incident_id;
  IF inc.id IS NULL THEN
    RAISE EXCEPTION 'Reporte no encontrado';
  END IF;

  IF my_role <> 'admin_general' THEN
    IF my_role = 'responsable_robos' AND inc.type <> 'robo' THEN
      RAISE EXCEPTION 'Sin permiso para gestionar este tipo de reporte' USING ERRCODE = '42501';
    ELSIF my_role = 'responsable_accidentes' AND inc.type NOT IN ('accidente', 'panico') THEN
      RAISE EXCEPTION 'Sin permiso para gestionar este tipo de reporte' USING ERRCODE = '42501';
    ELSIF my_role = 'responsable_infraestructura' AND inc.type <> 'infraestructura' THEN
      RAISE EXCEPTION 'Sin permiso para gestionar este tipo de reporte' USING ERRCODE = '42501';
    ELSIF my_role = 'estudiante' THEN
      RAISE EXCEPTION 'Sin permiso para gestionar reportes' USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE public.incidents
  SET status = p_status
  WHERE id = p_incident_id
  RETURNING * INTO inc;

  RETURN inc;
END;
$$;

REVOKE ALL ON FUNCTION public.set_incident_status(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_incident_status(UUID, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3) create_incident, toggle_incident_like e incidents RLS:
--    exigir cuenta activa e impedir votos en incidentes cerrados/rechazados.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "incidents_insert_own" ON public.incidents;
CREATE POLICY "incidents_insert_own"
  ON public.incidents FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = created_by
    AND status = 'activo'
    AND likes_count = 0
    AND verified = false
    AND verified_at IS NULL
    AND notified_at IS NULL
    AND verified_notified_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.active = true
    )
  );

DROP POLICY IF EXISTS "incidents_delete_own" ON public.incidents;
CREATE POLICY "incidents_delete_own"
  ON public.incidents FOR DELETE
  TO authenticated
  USING (
    auth.uid() = created_by
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.active = true
    )
  );

CREATE OR REPLACE FUNCTION public.create_incident(
  p_type TEXT,
  p_description TEXT,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION,
  p_category TEXT DEFAULT NULL,
  p_severity TEXT DEFAULT NULL
)
RETURNS public.incidents
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
  is_active BOOLEAN;
  row public.incidents;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT p.active INTO is_active FROM public.profiles p WHERE p.id = uid;
  IF COALESCE(is_active, false) = false THEN
    RAISE EXCEPTION 'Cuenta no activa' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.incidents (type, category, severity, description, lat, lng, created_by)
  VALUES (
    p_type,
    NULLIF(p_category, ''),
    NULLIF(p_severity, ''),
    COALESCE(p_description, ''),
    p_lat,
    p_lng,
    uid
  )
  RETURNING * INTO row;

  RETURN row;
END;
$$;

REVOKE ALL ON FUNCTION public.create_incident(TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_incident(TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.toggle_incident_like(p_incident_id UUID)
RETURNS TABLE (likes_count INT, liked BOOLEAN, verified BOOLEAN, verified_now BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
  is_active BOOLEAN;
  inc_status TEXT;
  exists_vote BOOLEAN;
  new_count INT;
  now_liked BOOLEAN;
  was_verified BOOLEAN;
  is_verified BOOLEAN;
  just_verified BOOLEAN := false;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT p.active INTO is_active FROM public.profiles p WHERE p.id = uid;
  IF COALESCE(is_active, false) = false THEN
    RAISE EXCEPTION 'Cuenta no activa' USING ERRCODE = '42501';
  END IF;

  SELECT i.verified, i.status
  INTO was_verified, inc_status
  FROM public.incidents i
  WHERE i.id = p_incident_id;

  IF inc_status IS NULL THEN
    RAISE EXCEPTION 'Reporte no encontrado';
  END IF;
  IF inc_status IN ('cerrado', 'rechazado') THEN
    RAISE EXCEPTION 'No se puede confirmar un reporte cerrado o rechazado';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.incident_votes v
    WHERE v.incident_id = p_incident_id AND v.user_id = uid
  ) INTO exists_vote;

  IF exists_vote THEN
    DELETE FROM public.incident_votes
    WHERE incident_id = p_incident_id AND user_id = uid;
    now_liked := false;
  ELSE
    INSERT INTO public.incident_votes (incident_id, user_id)
    VALUES (p_incident_id, uid)
    ON CONFLICT DO NOTHING;
    now_liked := true;
  END IF;

  SELECT count(*)::INT INTO new_count
  FROM public.incident_votes
  WHERE incident_id = p_incident_id;

  is_verified := COALESCE(was_verified, false);
  IF new_count >= 3 AND NOT COALESCE(was_verified, false) THEN
    is_verified := true;
    just_verified := true;
  END IF;

  UPDATE public.incidents
  SET likes_count = new_count,
      verified = is_verified,
      verified_at = CASE WHEN just_verified THEN now() ELSE verified_at END
  WHERE id = p_incident_id;

  RETURN QUERY SELECT new_count, now_liked, is_verified, just_verified;
END;
$$;

REVOKE ALL ON FUNCTION public.toggle_incident_like(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toggle_incident_like(UUID) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4) upsert_device_token: validar cuenta activa, longitud de token y coords.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_device_token(
  p_token TEXT,
  p_platform TEXT DEFAULT 'android',
  p_lat DOUBLE PRECISION DEFAULT NULL,
  p_lng DOUBLE PRECISION DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
  is_active BOOLEAN;
  clean_token TEXT := trim(COALESCE(p_token, ''));
  clean_platform TEXT := COALESCE(NULLIF(trim(p_platform), ''), 'android');
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT p.active INTO is_active FROM public.profiles p WHERE p.id = uid;
  IF COALESCE(is_active, false) = false THEN
    RAISE EXCEPTION 'Cuenta no activa' USING ERRCODE = '42501';
  END IF;

  IF char_length(clean_token) < 1 OR char_length(clean_token) > 512 THEN
    RAISE EXCEPTION 'Token inválido';
  END IF;

  IF clean_platform NOT IN ('android', 'ios', 'web') THEN
    RAISE EXCEPTION 'Plataforma inválida';
  END IF;

  IF (p_lat IS NOT NULL AND (p_lat < -90 OR p_lat > 90))
     OR (p_lng IS NOT NULL AND (p_lng < -180 OR p_lng > 180)) THEN
    RAISE EXCEPTION 'Coordenadas inválidas';
  END IF;

  INSERT INTO public.device_tokens (token, user_id, platform, lat, lng, updated_at)
  VALUES (clean_token, uid, clean_platform, p_lat, p_lng, now())
  ON CONFLICT (token) DO UPDATE
  SET user_id = EXCLUDED.user_id,
      platform = EXCLUDED.platform,
      lat = COALESCE(EXCLUDED.lat, public.device_tokens.lat),
      lng = COALESCE(EXCLUDED.lng, public.device_tokens.lng),
      updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_device_token(TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_device_token(TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION)
  TO authenticated;

-- ---------------------------------------------------------------------------
-- 5) profiles y wearable_devices: limitar políticas a authenticated + active,
--    e impedir que authenticated modifique last_sos_at vía PostgREST.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "profiles_select_own" ON public.profiles;
CREATE POLICY "profiles_select_own"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = id AND active = true)
  WITH CHECK (auth.uid() = id AND active = true);

DROP POLICY IF EXISTS "profiles_select_admin" ON public.profiles;
CREATE POLICY "profiles_select_admin"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role = 'admin_general' AND p.active = true
    )
  );

DROP POLICY IF EXISTS "wearables_insert_own" ON public.wearable_devices;
CREATE POLICY "wearables_insert_own"
  ON public.wearable_devices FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND last_sos_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.active = true
    )
  );

DROP POLICY IF EXISTS "wearables_update_own" ON public.wearable_devices;
CREATE POLICY "wearables_update_own"
  ON public.wearable_devices FOR UPDATE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.active = true
    )
  )
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "wearables_select_admin" ON public.wearable_devices;
CREATE POLICY "wearables_select_admin"
  ON public.wearable_devices FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role = 'admin_general' AND p.active = true
    )
  );

REVOKE UPDATE ON public.wearable_devices FROM authenticated, anon;
GRANT UPDATE (label, active) ON public.wearable_devices TO authenticated;

-- ---------------------------------------------------------------------------
-- 6) handle_new_user y set_updated_at: escapar puntos en el regex del dominio
--    institucional y fijar search_path en set_updated_at.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  domain TEXT := 'uteq.edu.mx';
  escaped_domain TEXT := replace(domain, '.', '\.');
  user_email TEXT := lower(trim(NEW.email));
  matricula_val TEXT := trim(COALESCE(NEW.raw_user_meta_data->>'matricula', ''));
  nombre_val TEXT := trim(COALESCE(NEW.raw_user_meta_data->>'nombre', ''));
  apellidos_val TEXT := trim(COALESCE(NEW.raw_user_meta_data->>'apellidos', ''));
  telefono_val TEXT := trim(COALESCE(NEW.raw_user_meta_data->>'telefono', ''));
BEGIN
  IF user_email !~ ('@' || escaped_domain || '$') THEN
    RAISE EXCEPTION 'Solo se permiten correos institucionales @%.', domain
      USING ERRCODE = 'check_violation';
  END IF;

  IF matricula_val = '' THEN
    RAISE EXCEPTION 'La matrícula es obligatoria.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF nombre_val = '' OR apellidos_val = '' THEN
    RAISE EXCEPTION 'Nombre y apellidos son obligatorios.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF telefono_val = '' THEN
    RAISE EXCEPTION 'El teléfono es obligatorio.'
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.profiles (id, matricula, nombre, apellidos, telefono, email)
  VALUES (NEW.id, matricula_val, nombre_val, apellidos_val, telefono_val, user_email);

  RETURN NEW;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Matrícula o correo ya registrado.'
      USING ERRCODE = 'unique_violation';
END;
$$;

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
