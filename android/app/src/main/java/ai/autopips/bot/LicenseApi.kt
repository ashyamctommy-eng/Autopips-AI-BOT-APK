package ai.autopips.bot

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL

sealed class VerifyOutcome {
    data class Valid(
        val expiresAt: String?,
        val status: String?,
        val message: String
    ) : VerifyOutcome()

    data class Denied(
        val message: String,
        val reason: String?,
        val status: String?
    ) : VerifyOutcome()

    data class Unreachable(val message: String) : VerifyOutcome()
}

/**
 * Talks to the deployed Railway portal. No API key or secret ships in the APK:
 * verification is keyed by the license key plus this device's ANDROID_ID.
 */
object LicenseApi {

    private const val ENDPOINT =
        "https://autopips-ai-bot-apk-production.up.railway.app/api/v1/license/verify"
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val READ_TIMEOUT_MS = 20_000

    fun verify(licenseKey: String, deviceHwid: String): VerifyOutcome {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(ENDPOINT).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Accept", "application/json")
                setRequestProperty("User-Agent", "AutoPips-Android/2.5.0")
            }

            val payload = JSONObject()
                .put("license_key", licenseKey)
                .put("device_hwid", deviceHwid)
                .toString()
            connection.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }

            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()

            if (body.isBlank()) {
                return VerifyOutcome.Unreachable(
                    "The license server returned an empty response (HTTP $code). Try again in a moment."
                )
            }

            val json = try {
                JSONObject(body)
            } catch (e: Exception) {
                return VerifyOutcome.Unreachable(
                    if (code in 200..299) {
                        "Unexpected response from the license server. Try again in a moment."
                    } else {
                        "The license server rejected the request (HTTP $code). Try again in a moment."
                    }
                )
            }

            val valid = json.optBoolean("valid", false)
            val message = json.optString("message").takeIf { it.isNotBlank() }
                ?: if (valid) "License verified." else "Access denied by the license server."
            val status = json.optString("status").takeIf { it.isNotBlank() && it != "null" }
            val reason = json.optString("reason").takeIf { it.isNotBlank() && it != "null" }
            val expires = json.optString("expires_at")
                .takeIf { it.isNotBlank() && it != "null" && it != "undefined" }

            if (valid) {
                VerifyOutcome.Valid(expires, status, message)
            } else {
                VerifyOutcome.Denied(message, reason, status)
            }
        } catch (e: SocketTimeoutException) {
            VerifyOutcome.Unreachable(
                "The license server took too long to respond. Check your connection and try again."
            )
        } catch (e: IOException) {
            VerifyOutcome.Unreachable(
                "Can't reach the license server. Check your internet connection and try again."
            )
        } catch (e: Exception) {
            VerifyOutcome.Unreachable("License verification failed unexpectedly. Try again in a moment.")
        } finally {
            connection?.disconnect()
        }
    }
}
