package ai.autopips.bot

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

/**
 * Encrypted storage for the license key and the last verification result.
 * Falls back to private SharedPreferences only if the Android keystore is
 * unavailable, so a broken keystore cannot crash the app on launch.
 */
object LicenseStore {

    private const val FILE = "autopips_license_v1"
    private const val FALLBACK_FILE = "autopips_license_fallback_v1"

    private const val KEY_LICENSE = "license_key"
    private const val KEY_EXPIRES = "expires_at"
    private const val KEY_STATUS = "status"
    private const val KEY_MESSAGE = "last_message"
    private const val KEY_LAST_VALID = "last_valid"
    private const val KEY_LAST_CHECK = "last_check_ms"

    @Volatile
    private var cached: SharedPreferences? = null

    private fun prefs(context: Context): SharedPreferences {
        cached?.let { return it }
        synchronized(this) {
            cached?.let { return it }
            val app = context.applicationContext
            val prefs = try {
                val masterKey = MasterKey.Builder(app)
                    .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                    .build()
                EncryptedSharedPreferences.create(
                    app,
                    FILE,
                    masterKey,
                    EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                    EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
                )
            } catch (t: Throwable) {
                app.getSharedPreferences(FALLBACK_FILE, Context.MODE_PRIVATE)
            }
            cached = prefs
            return prefs
        }
    }

    fun licenseKey(context: Context): String? =
        prefs(context).getString(KEY_LICENSE, null)?.takeIf { it.isNotBlank() }

    fun hasStoredKey(context: Context): Boolean = licenseKey(context) != null

    fun saveValid(context: Context, key: String, outcome: VerifyOutcome.Valid) {
        prefs(context).edit()
            .putString(KEY_LICENSE, key)
            .putString(KEY_EXPIRES, outcome.expiresAt)
            .putString(KEY_STATUS, outcome.status ?: "ACTIVE")
            .putString(KEY_MESSAGE, outcome.message)
            .putBoolean(KEY_LAST_VALID, true)
            .putLong(KEY_LAST_CHECK, System.currentTimeMillis())
            .apply()
    }

    fun saveDenied(context: Context, outcome: VerifyOutcome.Denied) {
        prefs(context).edit()
            .putString(KEY_MESSAGE, outcome.message)
            .putString(KEY_STATUS, outcome.status ?: "LOCKED")
            .putBoolean(KEY_LAST_VALID, false)
            .putLong(KEY_LAST_CHECK, System.currentTimeMillis())
            .apply()
    }

    fun clear(context: Context) {
        prefs(context).edit().clear().apply()
    }
}
