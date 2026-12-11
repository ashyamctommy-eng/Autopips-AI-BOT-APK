package ai.autopips.bot

import android.content.Context
import android.provider.Settings
import android.os.Build

object DeviceIdentity {

    /**
     * Settings.Secure.ANDROID_ID. On Android 8+ this value is scoped to the
     * app signing key and user, which is exactly what a device-bound license needs.
     */
    fun hwid(context: Context): String {
        val androidId = Settings.Secure.getString(
            context.contentResolver,
            Settings.Secure.ANDROID_ID
        )
        if (!androidId.isNullOrBlank()) return androidId
        val fallback = "${Build.MANUFACTURER}-${Build.MODEL}-${Build.DEVICE}"
            .replace(" ", "")
            .lowercase()
        return if (fallback.length >= 6) fallback else "android-unknown-device"
    }

    fun short(hwid: String): String =
        if (hwid.length <= 12) hwid else "${hwid.take(6)}…${hwid.takeLast(4)}"
}
