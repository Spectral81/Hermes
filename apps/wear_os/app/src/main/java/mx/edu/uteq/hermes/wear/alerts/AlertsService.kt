package mx.edu.uteq.hermes.wear.alerts

import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import mx.edu.uteq.hermes.wear.data.ApiClient
import mx.edu.uteq.hermes.wear.data.ApiError
import mx.edu.uteq.hermes.wear.data.ApiException
import mx.edu.uteq.hermes.wear.data.SecureStore
import mx.edu.uteq.hermes.wear.device.LocationProvider

/**
 * Servicio en primer plano que consulta cada [POLL_INTERVAL_MS] las novedades del servidor
 * (reportes cercanos, alertas confirmadas y eventos abiertos) y las muestra como notificaciones.
 * Solo corre mientras el reloj está vinculado.
 */
class AlertsService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var pollJob: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val store = SecureStore(this)
        if (store.session() == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (!enterForeground(intent?.getBooleanExtra(EXTRA_FROM_BOOT, false) == true)) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (pollJob?.isActive != true) pollJob = scope.launch { pollLoop(store) }
        return START_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private fun enterForeground(fromBoot: Boolean): Boolean {
        val notification = AlertNotifier.serviceNotification(this)
        val wantsLocation = !fromBoot && LocationProvider(this).hasPermission()
        if (wantsLocation) {
            val started = runCatching {
                startForeground(
                    AlertNotifier.SERVICE_NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION,
                )
            }.isSuccess
            if (started) return true
        }
        return runCatching {
            startForeground(
                AlertNotifier.SERVICE_NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        }.isSuccess
    }

    private suspend fun pollLoop(store: SecureStore) {
        val api = ApiClient()
        val location = LocationProvider(this)
        var failures = 0
        while (scope.isActive) {
            val session = store.session()
            if (session == null) {
                stopSelf()
                return
            }
            var wait = POLL_INTERVAL_MS
            try {
                val fix = location.approximateFix()
                val result = api.alerts(session.credential, store.alertsSince(), fix?.lat, fix?.lng)
                result.alerts.asReversed().forEach { alert ->
                    if (store.markAlertNotified(alert.id)) AlertNotifier.show(this, alert)
                }
                store.saveAlertsSince(result.serverTime)
                failures = 0
            } catch (e: ApiException) {
                when (e.kind) {
                    ApiError.REVOKED -> {
                        store.wipe()
                        stopSelf()
                        return
                    }
                    ApiError.RATE_LIMIT -> wait = e.retryInMs.coerceIn(POLL_INTERVAL_MS, 120_000)
                    else -> {
                        failures += 1
                        wait = minOf(300_000L, POLL_INTERVAL_MS * (1L shl minOf(failures, 3)))
                    }
                }
            }
            delay(wait)
        }
    }

    companion object {
        private const val POLL_INTERVAL_MS = 45_000L
        private const val EXTRA_FROM_BOOT = "from_boot"

        /** Arranca el servicio si el sistema lo permite (app en primer plano o arranque del reloj). */
        fun start(context: Context, fromBoot: Boolean = false) {
            val intent = Intent(context, AlertsService::class.java).putExtra(EXTRA_FROM_BOOT, fromBoot)
            runCatching { ContextCompat.startForegroundService(context, intent) }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, AlertsService::class.java))
        }
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        if (SecureStore(context).session() != null) AlertsService.start(context, fromBoot = true)
    }
}
