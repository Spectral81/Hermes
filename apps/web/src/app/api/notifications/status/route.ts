import { NextResponse } from 'next/server';
import { requireAdminGeneral, serverError } from '@/lib/security/http';
import { createAdminClient } from '@/lib/supabase/admin';
import { isFcmConfigured } from '@/lib/notifications/fcm';
import {
  isSosWhatsAppReady,
  isWhatsAppConfigured,
  whatsAppSendMode,
} from '@/lib/notifications/whatsapp';

/** Diagnóstico: FCM / WhatsApp SOS / teléfonos (sin exponer secretos). */
export async function GET(request: Request) {
  const auth = await requireAdminGeneral(request);
  if (auth instanceof NextResponse) return auth;

  try {
    const admin = createAdminClient();
    const { count, error } = await admin
      .from('device_tokens')
      .select('*', { count: 'exact', head: true });

    const { count: withGps } = await admin
      .from('device_tokens')
      .select('*', { count: 'exact', head: true })
      .not('lat', 'is', null)
      .not('lng', 'is', null);

    const { count: profilesActive } = await admin
      .from('profiles')
      .select('*', { count: 'exact', head: true })
      .eq('active', true);

    const { count: profilesWithPhone } = await admin
      .from('profiles')
      .select('*', { count: 'exact', head: true })
      .eq('active', true)
      .not('telefono', 'is', null)
      .neq('telefono', '');

    const mode = whatsAppSendMode();

    let hint = 'OK';
    if (!isFcmConfigured()) {
      hint =
        'Faltan FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL o FIREBASE_PRIVATE_KEY en Railway';
    } else if (!isWhatsAppConfigured()) {
      hint = 'WhatsApp SOS: faltan WHATSAPP_ACCESS_TOKEN y WHATSAPP_PHONE_NUMBER_ID';
    } else if (!isSosWhatsAppReady()) {
      hint =
        'WhatsApp SOS: configura WHATSAPP_TEMPLATE_NAME (producción) o WHATSAPP_ALLOW_TEXT=true (pruebas)';
    } else if ((profilesWithPhone ?? 0) === 0) {
      hint =
        'Ningún perfil tiene telefono — UPDATE profiles SET telefono = \'5512345678\' WHERE email = \'...\'';
    } else if (mode === 'text') {
      hint =
        'Modo texto: Meta suele no entregar. Usa WHATSAPP_TEMPLATE_NAME=hello_world (prueba) o tu plantilla aprobada';
    } else if ((count ?? 0) === 0) {
      hint = 'No hay tokens push — abre la app en cada teléfono con sesión y GPS';
    }

    return NextResponse.json({
      fcmConfigured: isFcmConfigured(),
      whatsAppConfigured: isWhatsAppConfigured(),
      sosWhatsAppReady: isSosWhatsAppReady(),
      whatsAppMode: mode,
      profilesActive: profilesActive ?? 0,
      profilesWithPhone: profilesWithPhone ?? 0,
      deviceTokens: error ? null : count ?? 0,
      deviceTokensWithGps: withGps ?? 0,
      hint,
    });
  } catch (e) {
    return serverError('notifications:status', e, 'Error de diagnóstico.');
  }
}
