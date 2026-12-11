package ai.autopips.bot

import java.text.ParseException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.ceil

object Dates {

    private val parsePatterns = listOf(
        "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
        "yyyy-MM-dd'T'HH:mm:ssXXX",
        "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
        "yyyy-MM-dd'T'HH:mm:ss'Z'"
    )

    private fun parse(iso: String?): Date? {
        if (iso.isNullOrBlank()) return null
        for (pattern in parsePatterns) {
            try {
                val format = SimpleDateFormat(pattern, Locale.US)
                if (pattern.endsWith("'Z'")) format.timeZone = TimeZone.getTimeZone("UTC")
                return format.parse(iso)
            } catch (_: ParseException) {
                // Try the next pattern.
            }
        }
        return null
    }

    fun humanExpiry(iso: String?): String {
        val date = parse(iso) ?: return "Not provided"
        return SimpleDateFormat("d MMM yyyy, HH:mm", Locale.getDefault()).format(date)
    }

    fun daysLeft(iso: String?): Long? {
        val date = parse(iso) ?: return null
        val diff = date.time - System.currentTimeMillis()
        if (diff <= 0L) return 0L
        return ceil(diff / 86_400_000.0).toLong()
    }

    fun clockNow(): String =
        SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
}
