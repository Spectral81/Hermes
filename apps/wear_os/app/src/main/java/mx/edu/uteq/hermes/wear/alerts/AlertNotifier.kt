package mx.edu.uteq.hermes.wear.alerts

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import mx.edu.uteq.hermes.wear.MainActivity
import mx.edu.uteq.hermes.wear.R
import mx.edu.uteq.hermes.wear.data.AlertKind
import mx.edu.uteq.hermes.wear.data.WatchAlert

object AlertNotifier {
    const val CHANNEL_SERVICE = "hermes_service"
    const val CHANNEL_ALERTS = "hermes_alerts"
    const val CHANNEL_EVENTS = "hermes_events_v2"
    const val SERVICE_NOTIFICATION_ID = 1

    private val ALERT_VIBRATION = longArrayOf(0, 400, 150, 400, 150, 600)
    private val EVENT_VIBRATION = longArrayOf(0, 200, 100, 200)

    fun ensureChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_SERVICE, "Vigilancia HERMES", NotificationManager.IMPORTANCE_MIN).apply {
                description = "Mantiene el reloj atento a alertas cercanas y eventos."
                setShowBadge(false)
            },
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ALERTS, "Alertas de seguridad", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Reportes cercanos y alertas confirmadas."
                enableVibration(true)
                vibrationPattern = ALERT_VIBRATION
            },
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_EVENTS, "Eventos del campus", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Eventos que se abren en el campus."
                enableVibration(true)
                vibrationPattern = EVENT_VIBRATION
            },
        )
    }

    fun canPostNotifications(context: Context): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED

    fun serviceNotification(context: Context): Notification {
        ensureChannels(context)
        return Notification.Builder(context, CHANNEL_SERVICE)
            .setSmallIcon(R.drawable.ic_stat_hermes)
            .setContentTitle("HERMES activo")
            .setContentText("Atento a alertas y eventos")
            .setOngoing(true)
            .setContentIntent(openAppIntent(context))
            .build()
    }

    fun show(context: Context, alert: WatchAlert) {
        if (!canPostNotifications(context)) return
        ensureChannels(context)
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val isEvent = alert.kind == AlertKind.EVENT
        val notification = Notification.Builder(context, if (isEvent) CHANNEL_EVENTS else CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_hermes)
            .setContentTitle(alert.title)
            .setContentText(alert.body)
            .setStyle(Notification.BigTextStyle().bigText(alert.body))
            .setCategory(
                when (alert.kind) {
                    AlertKind.NEARBY -> Notification.CATEGORY_ALARM
                    AlertKind.VERIFIED -> Notification.CATEGORY_STATUS
                    AlertKind.EVENT -> Notification.CATEGORY_EVENT
                },
            )
            .setAutoCancel(true)
            .setContentIntent(openAppIntent(context))
            .build()
        manager.notify(alert.id.hashCode(), notification)
    }

    private fun openAppIntent(context: Context): PendingIntent =
        PendingIntent.getActivity(
            context,
            0,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
}
