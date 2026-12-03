-- HERMES-002: relojes inteligentes (Wear OS) con credencial por dispositivo.
-- Reemplaza el flujo de pulsera ESP32 con clave compartida.
-- Solo el backend (service_role) accede a estas tablas; no hay políticas para clientes.

CREATE TABLE IF NOT EXISTS public.watch_pairings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  install_id TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_id UUID,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT watch_pairings_status_check CHECK (status IN ('pending', 'linked')),
  CONSTRAINT watch_pairings_code_format CHECK (code ~ '^HMS-[A-Z0-9]{4}$'),
  CONSTRAINT watch_pairings_hash_format CHECK (secret_hash ~ '^[a-f0-9]{64}$')
);

CREATE INDEX IF NOT EXISTS watch_pairings_code_idx ON public.watch_pairings(code) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS watch_pairings_install_idx ON public.watch_pairings(install_id);
CREATE INDEX IF NOT EXISTS watch_pairings_expires_idx ON public.watch_pairings(expires_at);

CREATE TABLE IF NOT EXISTS public.watch_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  install_id TEXT NOT NULL,
  model TEXT,
  label TEXT NOT NULL DEFAULT 'Reloj HERMES',
  token_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  token_expires_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ,
  last_sos_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoked_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT watch_devices_status_check CHECK (status IN ('active', 'revoked')),
  CONSTRAINT watch_devices_hash_format CHECK (token_hash ~ '^[a-f0-9]{64}$')
);

-- Un reloj físico solo puede estar activo en una cuenta a la vez.
CREATE UNIQUE INDEX IF NOT EXISTS watch_devices_active_install_idx
  ON public.watch_devices(install_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS watch_devices_user_idx ON public.watch_devices(user_id);

CREATE TABLE IF NOT EXISTS public.watch_audit_log (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID,
  device_id UUID,
  action TEXT NOT NULL,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS watch_audit_log_device_idx ON public.watch_audit_log(device_id, created_at DESC);

ALTER TABLE public.watch_pairings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.watch_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.watch_audit_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.watch_pairings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.watch_devices FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.watch_audit_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.watch_pairings, public.watch_devices, public.watch_audit_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.watch_audit_log_id_seq TO service_role;
