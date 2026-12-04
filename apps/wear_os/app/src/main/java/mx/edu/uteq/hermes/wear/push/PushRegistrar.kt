package mx.edu.uteq.hermes.wear.push

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.tasks.await
import mx.edu.uteq.hermes.wear.data.ApiClient
import mx.edu.uteq.hermes.wear.data.SecureStore
import mx.edu.uteq.hermes.wear.device.LocationProvider

object PushRegistrar {
    /**
     * Envía al servidor el token FCM del reloj (y su posición, si hay permiso) para que le lleguen avisos.
     * Sin `google-services.json` en el build, Firebase no se inicializa y no hace nada.
     */
    suspend fun register(context: Context, withLocation: Boolean): Boolean {
        val app = context.applicationContext
        if (FirebaseApp.getApps(app).isEmpty()) return false
        val session = SecureStore(app).session() ?: return false
        val token = runCatching { FirebaseMessaging.getInstance().token.await() }.getOrNull() ?: return false
        val fix = if (withLocation) LocationProvider(app).currentFix() else null
        return runCatching { ApiClient().registerPushToken(session.credential, token, fix?.lat, fix?.lng) }.isSuccess
    }
}
