package ai.autopips.bot

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.button.MaterialButton
import com.google.android.material.textfield.TextInputEditText
import java.util.Locale

/**
 * Single-screen licensing shell.
 *
 * States: license entry, verifying, unlocked (with the reserved trading-engine slot),
 * hard lock (server said valid=false for a stored license) and connection error.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var screenEntry: View
    private lateinit var screenChecking: View
    private lateinit var screenUnlocked: View
    private lateinit var screenLocked: View
    private lateinit var screenError: View

    private lateinit var inputKey: TextInputEditText
    private lateinit var entryError: TextView
    private lateinit var deviceIdEntry: TextView
    private lateinit var btnVerify: MaterialButton
    private lateinit var checkingDevice: TextView

    private lateinit var textExpiry: TextView
    private lateinit var textDaysLeft: TextView
    private lateinit var textLicenseKey: TextView
    private lateinit var textDeviceUnlocked: TextView
    private lateinit var textLastChecked: TextView
    private lateinit var btnRecheck: MaterialButton

    private lateinit var lockMessage: TextView
    private lateinit var lockReason: TextView
    private lateinit var lockDevice: TextView
    private lateinit var btnRetryLock: MaterialButton
    private lateinit var lockSupport: TextView

    private lateinit var errorMessage: TextView
    private lateinit var btnRetryError: MaterialButton
    private lateinit var btnChangeKey: MaterialButton

    private val handler = Handler(Looper.getMainLooper())
    private var verifying = false
    private var lastAttemptedKey: String? = null
    private val hwid: String by lazy { DeviceIdentity.hwid(this) }

    private val periodicCheck = object : Runnable {
        override fun run() {
            val key = LicenseStore.licenseKey(this@MainActivity)
            if (!key.isNullOrBlank()) verify(key, fromEntry = false)
            handler.postDelayed(this, CHECK_INTERVAL_MS)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        screenEntry = findViewById(R.id.screenEntry)
        screenChecking = findViewById(R.id.screenChecking)
        screenUnlocked = findViewById(R.id.screenUnlocked)
        screenLocked = findViewById(R.id.screenLocked)
        screenError = findViewById(R.id.screenError)

        inputKey = findViewById(R.id.inputKey)
        entryError = findViewById(R.id.entryError)
        deviceIdEntry = findViewById(R.id.deviceIdEntry)
        btnVerify = findViewById(R.id.btnVerify)
        checkingDevice = findViewById(R.id.checkingDevice)

        textExpiry = findViewById(R.id.textExpiry)
        textDaysLeft = findViewById(R.id.textDaysLeft)
        textLicenseKey = findViewById(R.id.textLicenseKey)
        textDeviceUnlocked = findViewById(R.id.textDeviceUnlocked)
        textLastChecked = findViewById(R.id.textLastChecked)
        btnRecheck = findViewById(R.id.btnRecheck)

        lockMessage = findViewById(R.id.lockMessage)
        lockReason = findViewById(R.id.lockReason)
        lockDevice = findViewById(R.id.lockDevice)
        btnRetryLock = findViewById(R.id.btnRetryLock)
        lockSupport = findViewById(R.id.lockSupport)

        errorMessage = findViewById(R.id.errorMessage)
        btnRetryError = findViewById(R.id.btnRetryError)
        btnChangeKey = findViewById(R.id.btnChangeKey)

        btnVerify.setOnClickListener { submit() }
        btnRecheck.setOnClickListener {
            val key = LicenseStore.licenseKey(this)
            if (key.isNullOrBlank()) showEntry(null, null) else verify(key, fromEntry = false)
        }
        btnRetryLock.setOnClickListener {
            val key = LicenseStore.licenseKey(this)
            if (key.isNullOrBlank()) showEntry(null, null) else verify(key, fromEntry = false)
        }
        btnRetryError.setOnClickListener {
            val key = lastAttemptedKey ?: return@setOnClickListener
            verify(key, fromEntry = LicenseStore.licenseKey(this).isNullOrBlank())
        }
        btnChangeKey.setOnClickListener {
            LicenseStore.clear(this)
            showEntry(null, null)
        }
        lockSupport.setOnClickListener { openSupport() }
        inputKey.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_DONE || actionId == EditorInfo.IME_ACTION_GO) {
                submit()
                true
            } else {
                false
            }
        }

        if (LicenseStore.licenseKey(this).isNullOrBlank()) {
            showEntry(null, null)
        } else {
            showChecking()
        }
        VerificationScheduler.schedule(this)
    }

    override fun onResume() {
        super.onResume()
        val key = LicenseStore.licenseKey(this)
        if (key.isNullOrBlank()) {
            if (!verifying) showEntry(null, null)
        } else {
            verify(key, fromEntry = false)
        }
    }

    override fun onStart() {
        super.onStart()
        handler.removeCallbacks(periodicCheck)
        handler.postDelayed(periodicCheck, CHECK_INTERVAL_MS)
    }

    override fun onStop() {
        handler.removeCallbacks(periodicCheck)
        super.onStop()
    }

    override fun onDestroy() {
        handler.removeCallbacks(periodicCheck)
        super.onDestroy()
    }

    private fun submit() {
        val typed = inputKey.text?.toString()?.trim().orEmpty()
        val key = typed.uppercase(Locale.US).replace(" ", "")
        if (key.length < 8) {
            entryError.text = "Enter the license key from your portal dashboard."
            entryError.visibility = View.VISIBLE
            return
        }
        inputKey.setText(key)
        hideKeyboard()
        verify(key, fromEntry = true)
    }

    private fun verify(key: String, fromEntry: Boolean) {
        if (verifying) return
        verifying = true
        lastAttemptedKey = key
        btnVerify.isEnabled = false
        showChecking()

        Thread {
            val outcome = LicenseApi.verify(key, hwid)
            runOnUiThread {
                verifying = false
                btnVerify.isEnabled = true
                if (isFinishing || isDestroyed) return@runOnUiThread
                when (outcome) {
                    is VerifyOutcome.Valid -> {
                        LicenseStore.saveValid(this, key, outcome)
                        renderUnlocked(outcome)
                    }
                    is VerifyOutcome.Denied -> {
                        if (fromEntry) {
                            showEntry(outcome.message, key)
                        } else {
                            LicenseStore.saveDenied(this, outcome)
                            renderLocked(outcome)
                        }
                    }
                    is VerifyOutcome.Unreachable -> renderError(outcome.message)
                }
            }
        }.start()
    }

    private fun renderUnlocked(outcome: VerifyOutcome.Valid) {
        val days = Dates.daysLeft(outcome.expiresAt)
        textExpiry.text = Dates.humanExpiry(outcome.expiresAt)
        textDaysLeft.text = when {
            days == null -> "No expiry date returned by the server"
            days <= 0L -> "Expires today"
            days == 1L -> "1 day remaining"
            else -> "$days days remaining"
        }
        textDaysLeft.setTextColor(
            ContextCompat.getColor(
                this,
                if (days != null && days <= 7L) R.color.amber else R.color.green
            )
        )
        textLicenseKey.text = maskKey(LicenseStore.licenseKey(this))
        textDeviceUnlocked.text = hwid
        textLastChecked.text = "Last verified at ${Dates.clockNow()}"
        show(screenUnlocked)
    }

    private fun renderLocked(outcome: VerifyOutcome.Denied) {
        lockMessage.text = outcome.message.ifBlank { "Access denied by the license server." }
        val reason = (outcome.reason ?: outcome.status).orEmpty()
        if (reason.isBlank()) {
            lockReason.visibility = View.GONE
        } else {
            lockReason.text = reason.replace('_', ' ')
            lockReason.visibility = View.VISIBLE
        }
        lockDevice.text = "This device: ${DeviceIdentity.short(hwid)}"
        show(screenLocked)
    }

    private fun renderError(message: String) {
        errorMessage.text = message
        show(screenError)
    }

    private fun showEntry(error: String?, attemptedKey: String?) {
        deviceIdEntry.text = hwid
        if (attemptedKey != null) {
            inputKey.setText(attemptedKey)
        } else if (LicenseStore.licenseKey(this).isNullOrBlank()) {
            inputKey.setText("")
        }
        if (error.isNullOrBlank()) {
            entryError.visibility = View.GONE
        } else {
            entryError.text = error
            entryError.visibility = View.VISIBLE
        }
        show(screenEntry)
    }

    private fun showChecking() {
        checkingDevice.text = hwid
        show(screenChecking)
    }

    private fun show(target: View) {
        listOf(screenEntry, screenChecking, screenUnlocked, screenLocked, screenError).forEach {
            it.visibility = if (it === target) View.VISIBLE else View.GONE
        }
    }

    private fun maskKey(key: String?): String {
        if (key.isNullOrBlank()) return "—"
        val clean = key.trim()
        return if (clean.length <= 4) "••••" else "•••• •••• •••• ${clean.takeLast(4)}"
    }

    private fun hideKeyboard() {
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        imm.hideSoftInputFromWindow(inputKey.windowToken, 0)
    }

    private fun openSupport() {
        val intent = Intent(
            Intent.ACTION_SENDTO,
            Uri.parse("mailto:support@autopips.ai?subject=Auto%20Pips%20license%20help")
        )
        try {
            startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            Toast.makeText(this, "Email support@autopips.ai", Toast.LENGTH_LONG).show()
        }
    }

    companion object {
        private const val CHECK_INTERVAL_MS = 15L * 60L * 1000L
    }
}
