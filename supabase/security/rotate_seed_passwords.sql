-- Rota la contraseña de las cuentas semilla (admin@, robos@, emergencias@,
-- infraestructura@, estudiante@) que anteriormente usaban una contraseña por defecto.
--
-- Uso (Supabase -> SQL Editor):
--   1. Sustituye v_admin_password y v_other_password por contraseñas nuevas, largas y distintas.
--   2. Ejecuta el script. No guardes las contraseñas reales en el repositorio.
--   3. Si no necesitas alguna cuenta, pon v_disable_unused := true para bloquearla.

DO $$
DECLARE
  v_admin_password TEXT := 'CAMBIAR_ADMIN';
  v_other_password TEXT := 'CAMBIAR_OTRAS';
  v_disable_unused BOOLEAN := false;
BEGIN
  IF v_admin_password = 'CAMBIAR_ADMIN' OR v_other_password = 'CAMBIAR_OTRAS'
     OR length(v_admin_password) < 14 OR length(v_other_password) < 14 THEN
    RAISE EXCEPTION 'Define las contraseñas nuevas (mínimo 14 caracteres) antes de ejecutar.';
  END IF;

  UPDATE auth.users
  SET encrypted_password = crypt(v_admin_password, gen_salt('bf')),
      updated_at = now()
  WHERE lower(email) = 'admin@uteq.edu.mx';

  UPDATE auth.users
  SET encrypted_password = crypt(v_other_password, gen_salt('bf')),
      updated_at = now()
  WHERE lower(email) IN (
    'robos@uteq.edu.mx',
    'emergencias@uteq.edu.mx',
    'infraestructura@uteq.edu.mx',
    'estudiante@uteq.edu.mx'
  );

  IF v_disable_unused THEN
    UPDATE auth.users
    SET banned_until = 'infinity'
    WHERE lower(email) IN (
      'robos@uteq.edu.mx',
      'emergencias@uteq.edu.mx',
      'infraestructura@uteq.edu.mx',
      'estudiante@uteq.edu.mx'
    );
  END IF;

  -- Cierra sesiones abiertas con la contraseña anterior.
  DELETE FROM auth.refresh_tokens
  WHERE user_id::text IN (
    SELECT id::text FROM auth.users WHERE lower(email) IN (
      'admin@uteq.edu.mx', 'robos@uteq.edu.mx', 'emergencias@uteq.edu.mx',
      'infraestructura@uteq.edu.mx', 'estudiante@uteq.edu.mx'
    )
  );
END $$;
