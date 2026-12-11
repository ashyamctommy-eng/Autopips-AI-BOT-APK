package ai.autopips.bot

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters

/**
 * Background 15-minute re-check. It refreshes the stored state; the activity
 * re-verifies again whenever it comes to the foreground.
 */
class LicenseCheckWorker(
    appContext: Context,
    params: WorkerParameters
) : Worker(appContext, params) {

    override fun doWork(): Result {
        val context = applicationContext
        val key = LicenseStore.licenseKey(context) ?: return Result.success()
        val hwid = DeviceIdentity.hwid(context)

        return when (val outcome = LicenseApi.verify(key, hwid)) {
            is VerifyOutcome.Valid -> {
                LicenseStore.saveValid(context, key, outcome)
                Result.success()
            }
            is VerifyOutcome.Denied -> {
                LicenseStore.saveDenied(context, outcome)
                Result.success()
            }
            is VerifyOutcome.Unreachable -> Result.retry()
        }
    }
}
