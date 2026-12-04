package mx.edu.uteq.hermes.wear.data

import android.os.Build
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import mx.edu.uteq.hermes.wear.BuildConfig
import org.json.JSONObject

enum class ApiError { NETWORK, REVOKED, COOLDOWN, RATE_LIMIT, NOT_FOUND, SERVER }

class ApiException(
    val kind: ApiError,
    message: String,
    val retryInMs: Long = 0,
) : Exception(message)

data class PairStart(val pairingId: String, val code: String, val expiresInSec: Int)
data class PairStatus(val status: String, val deviceId: String?, val displayName: String?)
data class MeInfo(val displayName: String, val cooldownRemainingMs: Long)
data class SosResult(val cooldownMs: Long)

enum class AlertKind { NEARBY, VERIFIED, EVENT }

data class WatchAlert(
    val id: String,
    val kind: AlertKind,
    val title: String,
    val body: String,
)

data class AlertsResult(val serverTime: String, val alerts: List<WatchAlert>)

class ApiClient(private val baseUrl: String = BuildConfig.API_BASE_URL) {

    suspend fun pairStart(installId: String, secretHash: String): PairStart {
        val body = JSONObject()
            .put("install_id", installId)
            .put("secret_hash", secretHash)
            .put("model", "${Build.MANUFACTURER} ${Build.MODEL}".take(60))
        val json = request("POST", "/api/watch/pair/start", body)
        return PairStart(json.getString("pairing_id"), json.getString("code"), json.optInt("expires_in", 600))
    }

    suspend fun pairStatus(pairingId: String, secret: String): PairStatus {
        val body = JSONObject().put("pairing_id", pairingId).put("secret", secret)
        val json = request("POST", "/api/watch/pair/status", body)
        return PairStatus(
            json.optString("status", "invalid"),
            json.optString("device_id").ifEmpty { null },
            json.optString("display_name").ifEmpty { null },
        )
    }

    suspend fun me(credential: String): MeInfo {
        val json = request("GET", "/api/watch/me", null, credential)
        return MeInfo(json.optString("display_name", "Usuario"), json.optLong("cooldown_remaining_ms", 0))
    }

    suspend fun sos(credential: String, lat: Double?, lng: Double?, accuracy: Float?, source: String): SosResult {
        val body = JSONObject().put("source", source)
        if (lat != null && lng != null) {
            body.put("lat", lat).put("lng", lng)
            if (accuracy != null) body.put("accuracy", accuracy.toDouble())
        }
        val json = request("POST", "/api/watch/sos", body, credential)
        return SosResult(json.optLong("cooldown_ms", 30_000))
    }

    /** Novedades desde [since]; sin [since] solo devuelve el server_time para iniciar el cursor. */
    suspend fun alerts(credential: String, since: String?, lat: Double?, lng: Double?): AlertsResult {
        val query = buildList {
            if (since != null) add("since=" + URLEncoder.encode(since, "UTF-8"))
            if (lat != null && lng != null) {
                add("lat=$lat")
                add("lng=$lng")
            }
        }.joinToString("&")
        val json = request("GET", "/api/watch/alerts" + if (query.isEmpty()) "" else "?$query", null, credential)
        val list = json.optJSONArray("alerts")
        val alerts = buildList {
            if (list != null) {
                for (i in 0 until list.length()) {
                    val a = list.getJSONObject(i)
                    val kind = when (a.optString("kind")) {
                        "verified" -> AlertKind.VERIFIED
                        "event" -> AlertKind.EVENT
                        else -> AlertKind.NEARBY
                    }
                    add(WatchAlert(a.getString("id"), kind, a.optString("title"), a.optString("body")))
                }
            }
        }
        return AlertsResult(json.getString("server_time"), alerts)
    }

    suspend fun unlink(credential: String) {
        request("DELETE", "/api/watch/me", null, credential)
    }

    private suspend fun request(
        method: String,
        path: String,
        body: JSONObject?,
        credential: String? = null,
    ): JSONObject = withContext(Dispatchers.IO) {
        val conn = try {
            (URL(baseUrl + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = 8_000
                readTimeout = 10_000
                setRequestProperty("Accept", "application/json")
                if (credential != null) setRequestProperty("Authorization", "Bearer $credential")
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                }
            }
        } catch (e: IOException) {
            throw ApiException(ApiError.NETWORK, "Sin conexión")
        }

        try {
            if (body != null) conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val status = conn.responseCode
            val text = (if (status in 200..299) conn.inputStream else conn.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty()
            val json = runCatching { JSONObject(text) }.getOrDefault(JSONObject())

            when {
                status in 200..299 -> json
                status == 401 -> throw ApiException(ApiError.REVOKED, json.optString("code", "invalid"))
                status == 404 -> throw ApiException(ApiError.NOT_FOUND, "No encontrado")
                status == 429 && json.optString("code") == "cooldown" ->
                    throw ApiException(ApiError.COOLDOWN, "Espera", json.optLong("retry_in_ms", 30_000))
                status == 429 -> {
                    val retry = conn.getHeaderField("Retry-After")?.toLongOrNull() ?: 30L
                    throw ApiException(ApiError.RATE_LIMIT, "Demasiados intentos", retry * 1000)
                }
                else -> throw ApiException(ApiError.SERVER, "Error del servidor ($status)")
            }
        } catch (e: ApiException) {
            throw e
        } catch (e: IOException) {
            throw ApiException(ApiError.NETWORK, "Sin conexión")
        } finally {
            conn.disconnect()
        }
    }
}
