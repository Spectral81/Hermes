package mx.edu.uteq.hermes.wear.device

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.core.content.ContextCompat
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull

data class Fix(val lat: Double, val lng: Double, val accuracy: Float?)

class LocationProvider(private val context: Context) {

    fun hasPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    /**
     * Posición reciente para filtrar alertas por cercanía (consumo bajo). Usa la última conocida
     * de los últimos 5 min y, si no hay, pide una de precisión equilibrada (máx. 8 s).
     */
    @SuppressLint("MissingPermission")
    suspend fun approximateFix(): Fix? {
        if (!hasPermission()) return null
        val client = LocationServices.getFusedLocationProviderClient(context)
        val last = runCatching { withTimeoutOrNull(1_000) { client.lastLocation.await() } }.getOrNull()
        if (last != null && System.currentTimeMillis() - last.time < 5 * 60_000) {
            return Fix(last.latitude, last.longitude, last.accuracy)
        }
        val cancel = CancellationTokenSource()
        val fresh = runCatching {
            withTimeoutOrNull(8_000) {
                client.getCurrentLocation(Priority.PRIORITY_BALANCED_POWER_ACCURACY, cancel.token).await()
            }
        }.getOrNull()
        cancel.cancel()
        return fresh?.let { Fix(it.latitude, it.longitude, it.accuracy) }
    }

    /** Posición actual en máx. 5 s; si no hay, usa la última conocida reciente. Null → el servidor usa el campus. */
    @SuppressLint("MissingPermission")
    suspend fun currentFix(): Fix? {
        if (!hasPermission()) return null
        val client = LocationServices.getFusedLocationProviderClient(context)
        val cancel = CancellationTokenSource()
        val fresh = runCatching {
            withTimeoutOrNull(5_000) {
                client.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, cancel.token).await()
            }
        }.getOrNull()
        cancel.cancel()
        if (fresh != null) return Fix(fresh.latitude, fresh.longitude, fresh.accuracy)

        val last = runCatching { withTimeoutOrNull(1_000) { client.lastLocation.await() } }.getOrNull()
        if (last != null && System.currentTimeMillis() - last.time < 2 * 60_000) {
            return Fix(last.latitude, last.longitude, last.accuracy)
        }
        return null
    }
}

class Haptics(context: Context) {
    private val vibrator: Vibrator? = context.getSystemService(Vibrator::class.java)

    fun tick() = play(VibrationEffect.createOneShot(40, VibrationEffect.DEFAULT_AMPLITUDE))

    fun warning() = play(VibrationEffect.createWaveform(longArrayOf(0, 80, 80, 80), -1))

    fun success() = play(VibrationEffect.createOneShot(600, 255))

    private fun play(effect: VibrationEffect) {
        runCatching { vibrator?.vibrate(effect) }
    }
}

object DeviceStatus {
    fun batteryPercent(context: Context): Int {
        val intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
        return if (level >= 0 && scale > 0) level * 100 / scale else -1
    }

    fun isOnline(context: Context): Boolean {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return false
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }

    fun observeNetwork(context: Context, onChange: (Boolean) -> Unit): () -> Unit {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return {}
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = onChange(isOnline(context))
            override fun onLost(network: Network) = onChange(isOnline(context))
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) =
                onChange(isOnline(context))
        }
        cm.registerDefaultNetworkCallback(callback)
        return { runCatching { cm.unregisterNetworkCallback(callback) } }
    }
}
