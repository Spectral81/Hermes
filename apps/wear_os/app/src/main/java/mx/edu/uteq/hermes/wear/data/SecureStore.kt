package mx.edu.uteq.hermes.wear.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class Session(val deviceId: String, val secret: String, val displayName: String) {
    val credential: String get() = "$deviceId.$secret"
}

/**
 * Credenciales del reloj cifradas con AES-GCM; la clave vive en el Android Keystore
 * (no sale del hardware seguro y no se incluye en respaldos).
 */
class SecureStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    @Synchronized
    fun installId(): String {
        get(K_INSTALL)?.let { return it }
        val id = UUID.randomUUID().toString()
        put(K_INSTALL, id)
        return id
    }

    @Synchronized
    fun pairingSecret(): String {
        get(K_SECRET)?.let { return it }
        val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val secret = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        put(K_SECRET, secret)
        return secret
    }

    fun secretHash(secret: String): String =
        MessageDigest.getInstance("SHA-256").digest(secret.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    @Synchronized
    fun session(): Session? {
        val deviceId = get(K_DEVICE) ?: return null
        val secret = get(K_SECRET) ?: return null
        return Session(deviceId, secret, get(K_NAME) ?: "Usuario")
    }

    @Synchronized
    fun saveSession(deviceId: String, displayName: String) {
        put(K_DEVICE, deviceId)
        put(K_NAME, displayName)
        remove(K_PAIRING)
    }

    @Synchronized
    fun updateName(name: String) = put(K_NAME, name)

    @Synchronized
    fun pairingId(): String? = get(K_PAIRING)

    @Synchronized
    fun savePairingId(id: String) = put(K_PAIRING, id)

    @Synchronized
    fun cooldownUntil(): Long = get(K_COOLDOWN)?.toLongOrNull() ?: 0L

    @Synchronized
    fun saveCooldownUntil(epochMs: Long) = put(K_COOLDOWN, epochMs.toString())

    /** Cursor de alertas (server_time de la última consulta). No es secreto, va sin cifrar. */
    @Synchronized
    fun alertsSince(): String? = prefs.getString(K_ALERTS_SINCE, null)

    @Synchronized
    fun saveAlertsSince(serverTime: String) {
        prefs.edit().putString(K_ALERTS_SINCE, serverTime).apply()
    }

    /** Marca la alerta como entregada; devuelve false si ya se había mostrado. */
    @Synchronized
    fun markAlertNotified(alertId: String): Boolean {
        val seen = prefs.getString(K_ALERTS_SEEN, null)?.split('\n')?.filter { it.isNotEmpty() }.orEmpty()
        if (alertId in seen) return false
        val updated = (seen + alertId).takeLast(MAX_SEEN_ALERTS)
        prefs.edit().putString(K_ALERTS_SEEN, updated.joinToString("\n")).apply()
        return true
    }

    /** Elimina credenciales, identificadores y la clave del Keystore de este reloj. */
    @Synchronized
    fun wipe() {
        prefs.edit().clear().commit()
        runCatching {
            KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }.deleteEntry(KEY_ALIAS)
        }
    }

    private fun get(key: String): String? {
        val stored = prefs.getString(key, null) ?: return null
        return runCatching {
            val raw = Base64.decode(stored, Base64.NO_WRAP)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, raw, 0, IV_SIZE))
            String(cipher.doFinal(raw, IV_SIZE, raw.size - IV_SIZE), Charsets.UTF_8)
        }.getOrElse {
            wipe()
            null
        }
    }

    private fun put(key: String, value: String) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val encrypted = cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        prefs.edit().putString(key, Base64.encodeToString(encrypted, Base64.NO_WRAP)).apply()
    }

    private fun remove(key: String) {
        prefs.edit().remove(key).apply()
    }

    private fun secretKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val PREFS = "hermes_secure"
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val KEY_ALIAS = "hermes_watch_key"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_SIZE = 12
        const val K_INSTALL = "install_id"
        const val K_SECRET = "secret"
        const val K_DEVICE = "device_id"
        const val K_NAME = "display_name"
        const val K_PAIRING = "pairing_id"
        const val K_COOLDOWN = "cooldown_until"
        const val K_ALERTS_SINCE = "alerts_since"
        const val K_ALERTS_SEEN = "alerts_seen"
        const val MAX_SEEN_ALERTS = 100
    }
}
