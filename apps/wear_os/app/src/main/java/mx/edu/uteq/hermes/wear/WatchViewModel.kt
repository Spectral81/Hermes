package mx.edu.uteq.hermes.wear

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import mx.edu.uteq.hermes.wear.alerts.AlertNotifier
import mx.edu.uteq.hermes.wear.alerts.AlertsService
import mx.edu.uteq.hermes.wear.data.ApiClient
import mx.edu.uteq.hermes.wear.data.ApiError
import mx.edu.uteq.hermes.wear.data.ApiException
import mx.edu.uteq.hermes.wear.data.SecureStore
import mx.edu.uteq.hermes.wear.data.Session
import mx.edu.uteq.hermes.wear.device.DeviceStatus
import mx.edu.uteq.hermes.wear.device.Haptics
import mx.edu.uteq.hermes.wear.device.LocationProvider

sealed interface Screen {
    data object Boot : Screen
    data class Pairing(val code: String?, val secondsLeft: Int, val notice: String?) : Screen
    data object Unlinked : Screen
    data object Main : Screen
    data class Holding(val progress: Float) : Screen
    data object Sending : Screen
    data class Sent(val time: String) : Screen
    data class SendError(val message: String) : Screen
    data object Options : Screen
    data object ConfirmUnlink : Screen
    data object LocationPrompt : Screen
}

data class UiState(
    val screen: Screen = Screen.Boot,
    val displayName: String = "",
    val online: Boolean = true,
    val battery: Int = -1,
    val clock: String = "",
    val cooldownSeconds: Int = 0,
) {
    val lowBattery: Boolean get() = battery in 0..15
}

class WatchViewModel(app: Application) : AndroidViewModel(app) {
    private val store = SecureStore(app)
    private val api = ApiClient()
    private val haptics = Haptics(app)
    private val location = LocationProvider(app)
    private val clockFormat = DateTimeFormatter.ofPattern("HH:mm")

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    private var session: Session? = null
    private var pairingJob: Job? = null
    private var holdJob: Job? = null
    private var sendJob: Job? = null
    private var sentJob: Job? = null
    private var cooldownUntil = 0L
    private var locationAsked = false
    private var pendingSince = 0L
    private var unregisterNetwork: (() -> Unit)? = null

    init {
        session = store.session()
        cooldownUntil = store.cooldownUntil()
        _state.update {
            it.copy(
                online = DeviceStatus.isOnline(getApplication()),
                battery = DeviceStatus.batteryPercent(getApplication()),
                displayName = session?.displayName.orEmpty(),
            )
        }
        unregisterNetwork = DeviceStatus.observeNetwork(getApplication()) { online -> onNetwork(online) }
        startTicker()
        if (session != null) {
            setScreen(Screen.Main)
            viewModelScope.launch { refreshSession() }
        } else {
            startPairing()
        }
    }

    override fun onCleared() {
        unregisterNetwork?.invoke()
        super.onCleared()
    }

    private fun setScreen(screen: Screen) = _state.update { it.copy(screen = screen) }

    private fun startTicker() {
        viewModelScope.launch {
            var tick = 0
            while (isActive) {
                val remainingMs = cooldownUntil - System.currentTimeMillis()
                _state.update {
                    it.copy(
                        clock = LocalTime.now().format(clockFormat),
                        cooldownSeconds = if (remainingMs > 0) ((remainingMs + 999) / 1000).toInt() else 0,
                        battery = if (tick % 20 == 0) DeviceStatus.batteryPercent(getApplication()) else it.battery,
                    )
                }
                tick += 1
                delay(500)
            }
        }
    }

    private fun onNetwork(online: Boolean) {
        _state.update { it.copy(online = online) }
        if (!online) return
        val current = _state.value.screen
        val fresh = System.currentTimeMillis() - pendingSince < PENDING_MAX_AGE_MS
        if (current is Screen.SendError && fresh) {
            sendSos()
        } else if (session != null) {
            viewModelScope.launch { refreshSession() }
        }
    }

    private suspend fun refreshSession() {
        val s = session ?: return
        try {
            val info = api.me(s.credential)
            store.updateName(info.displayName)
            cooldownUntil = maxOf(cooldownUntil, System.currentTimeMillis() + info.cooldownRemainingMs)
            store.saveCooldownUntil(cooldownUntil)
            _state.update { it.copy(displayName = info.displayName) }
        } catch (e: ApiException) {
            if (e.kind == ApiError.REVOKED) revokeLocally()
        }
    }

    private fun revokeLocally() {
        cancelSosJobs()
        pairingJob?.cancel()
        AlertsService.stop(getApplication())
        store.wipe()
        session = null
        cooldownUntil = 0
        _state.update { it.copy(displayName = "", screen = Screen.Unlinked) }
        haptics.warning()
    }

    // ── Vinculación ───────────────────────────────────────────────────────────

    fun startPairing() {
        pairingJob?.cancel()
        setScreen(Screen.Pairing(null, 0, null))
        pairingJob = viewModelScope.launch {
            var failures = 0
            while (isActive && session == null) {
                val secret = store.pairingSecret()
                val started = try {
                    api.pairStart(store.installId(), store.secretHash(secret))
                } catch (e: ApiException) {
                    failures += 1
                    val wait = if (e.kind == ApiError.RATE_LIMIT) e.retryInMs.coerceIn(5_000, 120_000)
                    else backoff(failures)
                    val notice = if (e.kind == ApiError.NETWORK) "Sin conexión. Reintentando…"
                    else "No se pudo generar el código. Reintentando…"
                    setScreen(Screen.Pairing(null, 0, notice))
                    delay(wait)
                    continue
                }
                failures = 0
                store.savePairingId(started.pairingId)
                val expiresAt = System.currentTimeMillis() + started.expiresInSec * 1000L
                var pollFailures = 0

                while (isActive) {
                    val left = ((expiresAt - System.currentTimeMillis()) / 1000).toInt()
                    if (left <= 0) break
                    setScreen(Screen.Pairing(started.code, left, null))
                    try {
                        val status = api.pairStatus(started.pairingId, secret)
                        pollFailures = 0
                        if (status.status == "linked" && status.deviceId != null) {
                            completePairing(status.deviceId, status.displayName ?: "Usuario")
                            return@launch
                        }
                        if (status.status == "expired" || status.status == "invalid") break
                        delay(3_000)
                    } catch (e: ApiException) {
                        if (e.kind == ApiError.NOT_FOUND) break
                        pollFailures += 1
                        val wait = if (e.kind == ApiError.RATE_LIMIT) e.retryInMs.coerceIn(5_000, 60_000)
                        else backoff(pollFailures)
                        delay(wait)
                    }
                }
            }
        }
    }

    private fun completePairing(deviceId: String, displayName: String) {
        store.saveSession(deviceId, displayName)
        session = store.session()
        haptics.success()
        _state.update { it.copy(displayName = displayName) }
        setScreen(Screen.Main)
        AlertsService.start(getApplication())
        maybePromptLocation()
    }

    private fun backoff(failures: Int): Long = minOf(30_000L, 2_000L * (1L shl minOf(failures, 4)))

    // ── Anti-disparos accidentales: el SOS solo sale si se mantiene presionado todo el tiempo ──

    fun holdStart() {
        if (_state.value.screen != Screen.Main || _state.value.cooldownSeconds > 0) return
        if (session == null) return
        holdJob?.cancel()
        haptics.tick()
        holdJob = viewModelScope.launch {
            val started = System.currentTimeMillis()
            var ticks = 0
            while (isActive) {
                val elapsed = System.currentTimeMillis() - started
                val progress = (elapsed / HOLD_MS.toFloat()).coerceAtMost(1f)
                setScreen(Screen.Holding(progress))
                if (elapsed / HOLD_TICK_MS > ticks) {
                    ticks += 1
                    haptics.tick()
                }
                if (progress >= 1f) {
                    haptics.success()
                    sendSos()
                    return@launch
                }
                delay(30)
            }
        }
    }

    fun holdRelease() {
        if (_state.value.screen is Screen.Holding) {
            holdJob?.cancel()
            haptics.warning()
            setScreen(Screen.Main)
        }
    }

    // ── Envío ─────────────────────────────────────────────────────────────────

    fun sendSos() {
        val s = session ?: return
        sendJob?.cancel()
        sendJob = viewModelScope.launch {
            setScreen(Screen.Sending)
            val fix = location.currentFix()
            try {
                val result = api.sos(
                    s.credential,
                    fix?.lat,
                    fix?.lng,
                    fix?.accuracy,
                    if (fix != null) "watch" else "approx",
                )
                pendingSince = 0
                cooldownUntil = System.currentTimeMillis() + result.cooldownMs
                store.saveCooldownUntil(cooldownUntil)
                haptics.success()
                val time = LocalTime.now().format(clockFormat)
                setScreen(Screen.Sent(time))
                sentJob?.cancel()
                sentJob = viewModelScope.launch {
                    delay(SENT_SCREEN_MS)
                    if (_state.value.screen is Screen.Sent) setScreen(Screen.Main)
                }
            } catch (e: ApiException) {
                haptics.warning()
                when (e.kind) {
                    ApiError.REVOKED -> revokeLocally()
                    ApiError.COOLDOWN -> {
                        cooldownUntil = System.currentTimeMillis() + e.retryInMs
                        store.saveCooldownUntil(cooldownUntil)
                        setScreen(Screen.Main)
                    }
                    ApiError.NETWORK -> {
                        if (pendingSince == 0L) pendingSince = System.currentTimeMillis()
                        setScreen(Screen.SendError("Sin conexión con HERMES. Se reintentará al recuperar red."))
                    }
                    else -> {
                        if (pendingSince == 0L) pendingSince = System.currentTimeMillis()
                        setScreen(Screen.SendError("El servidor no respondió. Intenta de nuevo o usa tu teléfono."))
                    }
                }
            }
        }
    }

    fun dismissError() {
        pendingSince = 0
        setScreen(Screen.Main)
    }

    private fun cancelSosJobs() {
        holdJob?.cancel()
        sendJob?.cancel()
        sentJob?.cancel()
        pendingSince = 0
    }

    // ── Opciones y desvinculación ─────────────────────────────────────────────

    fun openOptions() {
        if (_state.value.screen == Screen.Main) setScreen(Screen.Options)
    }

    fun askUnlink() = setScreen(Screen.ConfirmUnlink)

    fun backToMain() {
        if (session != null) setScreen(Screen.Main)
    }

    fun confirmUnlink() {
        val s = session
        viewModelScope.launch {
            if (s != null) runCatching { api.unlink(s.credential) }
            revokeLocally()
        }
    }

    // ── Permiso de ubicación ──────────────────────────────────────────────────

    fun maybePromptLocation() {
        if (session == null || locationAsked) return
        if (location.hasPermission() && AlertNotifier.canPostNotifications(getApplication())) return
        if (_state.value.screen == Screen.Main) {
            locationAsked = true
            setScreen(Screen.LocationPrompt)
        }
    }

    fun locationDecided() {
        if (_state.value.screen == Screen.LocationPrompt) setScreen(Screen.Main)
        if (session != null) AlertsService.start(getApplication())
    }

    fun onForeground() {
        _state.update { it.copy(battery = DeviceStatus.batteryPercent(getApplication()), online = DeviceStatus.isOnline(getApplication())) }
        if (session != null) {
            AlertsService.start(getApplication())
            viewModelScope.launch { refreshSession() }
            maybePromptLocation()
        }
    }

    private companion object {
        const val HOLD_MS = 3_000L
        const val HOLD_TICK_MS = 1_000L
        const val SENT_SCREEN_MS = 6_000L
        const val PENDING_MAX_AGE_MS = 2 * 60_000L
    }
}
