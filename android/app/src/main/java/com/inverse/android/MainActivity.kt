package com.inverse.android

import android.Manifest
import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject

class MainActivity : Activity() {
    private lateinit var status: TextView
    private lateinit var captureButton: Button
    private lateinit var stopButton: Button
    private lateinit var explanation: TextView
    private lateinit var privacy: TextView
    private lateinit var webView: WebView
    private var match: Match? = null
    private var syncActive = false
    private var lyricsOpened = false
    private var lyricsPageLoaded = false
    private var pendingMatch: Match? = null
    private var receiverRegistered = false

    private val captureReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            status.text = intent.getStringExtra(PlaybackCaptureService.EXTRA_MESSAGE)
                ?: "Audio capture finished."
            syncActive = intent.getBooleanExtra(PlaybackCaptureService.EXTRA_ACTIVE, false)
            captureButton.isEnabled = !syncActive
            captureButton.visibility = if (syncActive && lyricsOpened) View.GONE else View.VISIBLE
            captureButton.text = if (syncActive) "Sync is active" else "Start sync"
            stopButton.visibility = if (syncActive) View.VISIBLE else View.GONE

            if (intent.getBooleanExtra(PlaybackCaptureService.EXTRA_SUCCESS, false)) {
                val found = Match(
                    title = intent.getStringExtra(PlaybackCaptureService.EXTRA_TITLE).orEmpty(),
                    artist = intent.getStringExtra(PlaybackCaptureService.EXTRA_ARTIST).orEmpty(),
                    position = intent.getDoubleExtra(PlaybackCaptureService.EXTRA_POSITION, -1.0),
                )
                match = found
                if (!lyricsOpened) openLyrics(found) else dispatchMatch(found)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        buildScreen()
        registerCaptureReceiver()
    }

    override fun onDestroy() {
        if (receiverRegistered) unregisterReceiver(captureReceiver)
        webView.destroy()
        super.onDestroy()
    }

    private fun buildScreen() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(28), dp(24), dp(28))
            setBackgroundColor(0xFF0B0B12.toInt())
        }

        val title = TextView(this).apply {
            text = "InVerse"
            textSize = 32f
            setTextColor(0xFFF2F1FA.toInt())
            gravity = Gravity.CENTER
        }
        explanation = TextView(this).apply {
            text = "Play music in another app, then start sync here. InVerse will keep checking while it plays."
            textSize = 17f
            setTextColor(0xFFD4D2E2.toInt())
            gravity = Gravity.CENTER
            setPadding(0, dp(18), 0, dp(12))
        }
        privacy = TextView(this).apply {
            text = "Android asks for capture permission. InVerse samples 8 seconds about every 30 seconds and sends each sample for recognition. The ongoing notification has a Stop action. Some music apps block capture."
            textSize = 14f
            setTextColor(0xFF9B99AE.toInt())
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(28))
        }
        status = TextView(this).apply {
            text = "Choose Capture phone audio to begin."
            textSize = 15f
            setTextColor(0xFF54E0C0.toInt())
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(20))
        }
        captureButton = Button(this).apply {
            text = "Start sync"
            isAllCaps = false
            setOnClickListener { requestCapture() }
        }
        stopButton = Button(this).apply {
            text = "Stop sync"
            isAllCaps = false
            visibility = View.GONE
            setOnClickListener { stopSync() }
        }
        webView = WebView(this).apply {
            visibility = View.GONE
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String) {
                    lyricsPageLoaded = true
                    pendingMatch?.let(::dispatchMatch)
                }
            }
        }

        root.addView(title, matchWidth())
        root.addView(explanation, matchWidth())
        root.addView(privacy, matchWidth())
        root.addView(status, matchWidth())
        root.addView(captureButton, matchWidth())
        root.addView(stopButton, matchWidth())
        root.addView(webView, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            0,
            1f,
        ))
        setContentView(root)
    }

    private fun requestCapture() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_AUDIO_PERMISSION)
            return
        }
        requestProjectionConsent()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_AUDIO_PERMISSION) {
            if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
                requestProjectionConsent()
            } else {
                status.text = "Audio permission is needed to capture playback."
            }
        }
    }

    private fun requestProjectionConsent() {
        val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        status.text = "Approve Android's audio-capture prompt to continue."
        @Suppress("DEPRECATION")
        startActivityForResult(manager.createScreenCaptureIntent(), REQUEST_PROJECTION)
    }

    @Deprecated("Uses the system MediaProjection consent activity")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQUEST_PROJECTION) return
        if (resultCode != RESULT_OK || data == null) {
            status.text = "Audio capture was cancelled."
            return
        }

        captureButton.isEnabled = false
        status.text = "Starting sync…"
        val serviceIntent = Intent(this, PlaybackCaptureService::class.java).apply {
            putExtra(PlaybackCaptureService.EXTRA_RESULT_CODE, resultCode)
            putExtra(PlaybackCaptureService.EXTRA_PROJECTION_DATA, data)
        }
        startForegroundService(serviceIntent)
    }

    private fun openLyrics(found: Match) {
        lyricsOpened = true
        captureButton.visibility = if (syncActive) View.GONE else View.VISIBLE
        explanation.visibility = View.GONE
        privacy.visibility = View.GONE
        webView.visibility = View.VISIBLE
        val url = Uri.parse(BuildConfig.API_BASE_URL).buildUpon()
            .appendQueryParameter("native_title", found.title)
            .appendQueryParameter("native_artist", found.artist)
            .appendQueryParameter("native_position", found.position.toString())
            .build()
        lyricsPageLoaded = false
        webView.loadUrl(url.toString())
    }

    private fun dispatchMatch(found: Match) {
        pendingMatch = found
        if (!lyricsPageLoaded) return
        webView.evaluateJavascript(
            "window.InVerseNative && window.InVerseNative.updateMatch(" +
                "${JSONObject.quote(found.title)},${JSONObject.quote(found.artist)},${found.position});",
            null,
        )
        pendingMatch = null
    }

    private fun stopSync() {
        status.text = "Stopping sync…"
        startService(Intent(this, PlaybackCaptureService::class.java).setAction(PlaybackCaptureService.ACTION_STOP))
    }

    private fun registerCaptureReceiver() {
        val filter = IntentFilter(PlaybackCaptureService.ACTION_RESULT)
        ContextCompat.registerReceiver(this, captureReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        receiverRegistered = true
    }

    private fun matchWidth() = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
    )

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private data class Match(val title: String, val artist: String, val position: Double)

    companion object {
        private const val REQUEST_AUDIO_PERMISSION = 100
        private const val REQUEST_PROJECTION = 101
    }
}