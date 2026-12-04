import type { SupabaseClient, User } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';

export interface RegistrationAvailability {
  emailAvailable: boolean;
  matriculaAvailable: boolean;
  canRegister: boolean;
  emailMessage: string | null;
  matriculaMessage: string | null;
}

type ProfileRef = { id: string; email: string; matricula: string };

async function getAuthUser(admin: SupabaseClient, userId: string): Promise<User | null> {
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data.user) return null;
  return data.user;
}

async function getProfileByEmail(admin: SupabaseClient, email: string): Promise<ProfileRef | null> {
  const { data } = await admin
    .from('profiles')
    .select('id, email, matricula')
    .eq('email', email.trim().toLowerCase())
    .maybeSingle();
  return (data as ProfileRef | null) ?? null;
}

async function getProfileByMatricula(
  admin: SupabaseClient,
  matricula: string,
): Promise<ProfileRef | null> {
  const { data } = await admin
    .from('profiles')
    .select('id, email, matricula')
    .eq('matricula', matricula.trim())
    .maybeSingle();
  return (data as ProfileRef | null) ?? null;
}

/**
 * Una cuenta "ocupa" el correo/matrícula solo si su correo ya fue verificado.
 * Las cuentas sin verificar se reemplazan al registrarse de nuevo, para que nadie
 * pueda bloquear el correo de otra persona registrándolo sin confirmarlo.
 */
async function resolveOccupant(
  admin: SupabaseClient,
  profile: ProfileRef | null,
): Promise<{ occupied: boolean; unverifiedUserId: string | null }> {
  if (!profile) return { occupied: false, unverifiedUserId: null };
  const authUser = await getAuthUser(admin, profile.id);
  if (!authUser) return { occupied: false, unverifiedUserId: null };
  if (authUser.email_confirmed_at) return { occupied: true, unverifiedUserId: null };
  return { occupied: false, unverifiedUserId: authUser.id };
}

/** Consulta de disponibilidad (solo perfiles; sin recorrer la lista de usuarios de Auth). */
export async function checkRegistrationAvailability(
  email: string,
  matricula: string,
): Promise<RegistrationAvailability> {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedMatricula = matricula.trim();

  const none: RegistrationAvailability = {
    emailAvailable: true,
    matriculaAvailable: true,
    canRegister: false,
    emailMessage: null,
    matriculaMessage: null,
  };

  if (!normalizedEmail && !normalizedMatricula) return none;

  try {
    const admin = createAdminClient();

    let emailAvailable = true;
    let matriculaAvailable = true;
    let emailMessage: string | null = null;
    let matriculaMessage: string | null = null;

    if (normalizedEmail) {
      const occupant = await resolveOccupant(admin, await getProfileByEmail(admin, normalizedEmail));
      if (occupant.occupied) {
        emailAvailable = false;
        emailMessage = 'Este correo ya está registrado. Inicia sesión.';
      }
    }

    if (normalizedMatricula) {
      const occupant = await resolveOccupant(
        admin,
        await getProfileByMatricula(admin, normalizedMatricula),
      );
      if (occupant.occupied) {
        matriculaAvailable = false;
        matriculaMessage = 'Esta matrícula ya está registrada.';
      }
    }

    return {
      emailAvailable,
      matriculaAvailable,
      canRegister: emailAvailable && matriculaAvailable,
      emailMessage,
      matriculaMessage,
    };
  } catch (e) {
    console.error('[checkRegistrationAvailability]', e);
    return { ...none, canRegister: true };
  }
}

/** Libera registros sin verificar y rechaza correos/matrículas ya verificados. */
export async function prepareRegistrationSlots(
  email: string,
  matricula: string,
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedMatricula = matricula.trim();

  let admin: SupabaseClient;
  try {
    admin = createAdminClient();
  } catch (e) {
    console.error('[prepareRegistrationSlots] admin client', e);
    return { ok: false, error: 'El registro no está disponible por ahora.', status: 503 };
  }

  const byEmail = await resolveOccupant(admin, await getProfileByEmail(admin, normalizedEmail));
  if (byEmail.occupied) {
    return { ok: false, error: 'Este correo ya está registrado. Inicia sesión.', status: 409 };
  }

  const byMatricula = await resolveOccupant(
    admin,
    await getProfileByMatricula(admin, normalizedMatricula),
  );
  if (byMatricula.occupied) {
    return { ok: false, error: 'Esta matrícula ya está registrada.', status: 409 };
  }

  const staleIds = new Set(
    [byEmail.unverifiedUserId, byMatricula.unverifiedUserId].filter((id): id is string =>
      Boolean(id),
    ),
  );
  for (const id of staleIds) {
    await admin.auth.admin.deleteUser(id);
  }

  // Perfiles huérfanos (sin usuario en Auth) bloquearían los índices únicos.
  for (const profile of [
    await getProfileByEmail(admin, normalizedEmail),
    await getProfileByMatricula(admin, normalizedMatricula),
  ]) {
    if (profile && !(await getAuthUser(admin, profile.id))) {
      await admin.from('profiles').delete().eq('id', profile.id);
    }
  }

  return { ok: true };
}

export async function createAuthUserWithAdmin(
  admin: SupabaseClient,
  input: {
    email: string;
    password: string;
    matricula: string;
    nombre: string;
    apellidos: string;
    telefono: string;
  },
) {
  return admin.auth.admin.createUser({
    email: input.email.trim().toLowerCase(),
    password: input.password,
    // Sin verificación por correo: la cuenta queda lista para iniciar sesión.
    email_confirm: true,
    user_metadata: {
      matricula: input.matricula.trim(),
      nombre: input.nombre.trim(),
      apellidos: input.apellidos.trim(),
      telefono: input.telefono.trim(),
    },
  });
}
