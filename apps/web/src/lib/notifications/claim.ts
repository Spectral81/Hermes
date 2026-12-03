import type { SupabaseClient } from '@supabase/supabase-js';

export type NotificationClaimColumn = 'notified_at' | 'verified_notified_at';

/**
 * Reserva de forma atómica el envío de notificaciones de un reporte.
 * Devuelve false si ya se enviaron (evita reenvíos y abuso de correo/WhatsApp).
 */
export async function claimIncidentNotification(
  admin: SupabaseClient,
  incidentId: string,
  column: NotificationClaimColumn,
): Promise<boolean> {
  const { data, error } = await admin
    .from('incidents')
    .update({ [column]: new Date().toISOString() })
    .eq('id', incidentId)
    .is(column, null)
    .select('id');

  if (error) throw new Error(error.message);
  return (data?.length ?? 0) > 0;
}
