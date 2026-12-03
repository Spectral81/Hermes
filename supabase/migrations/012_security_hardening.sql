-- HERMES-002: endurecimiento de seguridad (hallazgos 1, 6, 7 y "panel de reportes abierto").
-- Ejecutar en Supabase -> SQL Editor ANTES de desplegar la versión nueva del backend.
-- Es idempotente.

-- ---------------------------------------------------------------------------
-- 1) Un usuario no puede cambiar su propio rol ni campos de identidad.
--    Solo service_role / postgres / funciones SECURITY DEFINER pueden hacerlo.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_profile_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.role IS DISTINCT FROM OLD.role
       OR NEW.active IS DISTINCT FROM OLD.active
       OR NEW.email IS DISTINCT FROM OLD.email
       OR NEW.matricula IS DISTINCT FROM OLD.matricula
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'No tienes permiso para modificar ese campo del perfil.'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_protect_privileged ON public.profiles;
CREATE TRIGGER profiles_protect_privileged
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_privileged_columns();

-- Defensa en profundidad: privilegios por columna (solo datos de contacto editables).
REVOKE UPDATE ON public.profiles FROM authenticated, anon;
GRANT UPDATE (nombre, apellidos, telefono) ON public.profiles TO authenticated;
REVOKE INSERT, DELETE ON public.profiles FROM authenticated, anon;

-- ---------------------------------------------------------------------------
-- 2) Reportes: columnas de control de notificaciones, validaciones y límites.
-- ---------------------------------------------------------------------------
ALTER TABLE public.incidents ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;
ALTER TABLE public.incidents ADD COLUMN IF NOT EXISTS verified_notified_at TIMESTAMPTZ;

-- Los reportes existentes ya fueron notificados (o no deben reenviarse).
UPDATE public.incidents SET notified_at = created_at WHERE notified_at IS NULL;
UPDATE public.incidents
SET verified_notified_at = COALESCE(verified_at, created_at)
WHERE verified = true AND verified_notified_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'incidents_description_len') THEN
    ALTER TABLE public.incidents
      ADD CONSTRAINT incidents_description_len CHECK (char_length(description) <= 1000) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'incidents_coords_range') THEN
    ALTER TABLE public.incidents
      ADD CONSTRAINT incidents_coords_range
      CHECK (lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180) NOT VALID;
  END IF;
END $$;

-- Insert directo (PostgREST): el usuario no puede fijar estado, votos ni marcas internas.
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
  );

-- Tope de creación de reportes por usuario (aplica a RPC, insert directo y backend).
CREATE OR REPLACE FUNCTION public.limit_incident_creation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  recent_count INT;
BEGIN
  SELECT count(*) INTO recent_count
  FROM public.incidents
  WHERE created_by = NEW.created_by
    AND created_at > now() - INTERVAL '1 hour';

  IF recent_count >= 10 THEN
    RAISE EXCEPTION 'Has alcanzado el límite de reportes por hora. Inténtalo más tarde.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS incidents_limit_creation ON public.incidents;
CREATE TRIGGER incidents_limit_creation
  BEFORE INSERT ON public.incidents
  FOR EACH ROW
  EXECUTE FUNCTION public.limit_incident_creation();

-- ---------------------------------------------------------------------------
-- 3) nearby_device_tokens: solo el backend (service_role); evita triangular usuarios.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.nearby_device_tokens(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.nearby_device_tokens(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 4) list_incidents_admin: solo roles de gestión, limitado al tipo de cada rol.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.list_incidents_admin();

CREATE FUNCTION public.list_incidents_admin()
RETURNS TABLE (
  id UUID,
  type TEXT,
  category TEXT,
  severity TEXT,
  description TEXT,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  status TEXT,
  likes_count INT,
  created_at TIMESTAMPTZ,
  created_by UUID,
  author_nombre TEXT,
  liked_by_me BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
  my_role TEXT;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT p.role INTO my_role FROM public.profiles p WHERE p.id = uid AND p.active = true;
  IF my_role IS NULL OR my_role = 'estudiante' THEN
    RAISE EXCEPTION 'Sin permiso para ver el panel de reportes' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    i.id, i.type, i.category, i.severity, i.description,
    i.lat, i.lng, i.status, i.likes_count, i.created_at, i.created_by,
    p.nombre AS author_nombre,
    EXISTS (
      SELECT 1 FROM public.incident_votes v
      WHERE v.incident_id = i.id AND v.user_id = uid
    ) AS liked_by_me
  FROM public.incidents i
  LEFT JOIN public.profiles p ON p.id = i.created_by
  WHERE i.created_at > now() - INTERVAL '30 days'
    AND (
      my_role = 'admin_general'
      OR (my_role = 'responsable_robos' AND i.type = 'robo')
      OR (my_role = 'responsable_accidentes' AND i.type IN ('accidente', 'panico'))
      OR (my_role = 'responsable_infraestructura' AND i.type = 'infraestructura')
    )
  ORDER BY i.created_at DESC
  LIMIT 1000;
END;
$$;

REVOKE ALL ON FUNCTION public.list_incidents_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_incidents_admin() TO authenticated;

-- ---------------------------------------------------------------------------
-- 5) Las RPC de la app no deben ser invocables sin sesión (anon).
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.list_incidents() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_incidents() TO authenticated;

REVOKE ALL ON FUNCTION public.create_incident(TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_incident(TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
  TO authenticated;

REVOKE ALL ON FUNCTION public.toggle_incident_like(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toggle_incident_like(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.set_incident_status(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_incident_status(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.ensure_my_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_my_profile() TO authenticated;

REVOKE ALL ON FUNCTION public.upsert_device_token(TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_device_token(TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION)
  TO authenticated;
