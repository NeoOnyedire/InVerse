package com.inverse.android

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max

class PlaybackCaptureService : Service() {
    @Volatile private var audioRecord: AudioRecord? = null
    @Volatile private var projection: MediaProjection? = null
    @Volatile private var projectionStopped = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        createNotificationChannel()
        val notification = Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("InVerse is capturing audio")
            .setContentText("Capturing an eight-second sample for song recognition")
            .setOngoing(true)
            .build()
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
        val resultData = intent?.let(::projectionData)
        if (resultCode != RESULT_OK || resultData == null) {
            finishWithError("Android did not provide capture permission.")
            return START_NOT_STICKY
        }

        Thread({ captureAndRecognize(resultCode, resultData) }, "InVersePlaybackCapture").start()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stopRecording()
        projection?.stop()
        projection = null
        super.onDestroy()
    }

    private fun projectionData(intent: Intent): Intent? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(EXTRA_PROJECTION_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(EXTRA_PROJECTION_DATA)
        }
    }

    private fun captureAndRecognize(resultCode: Int, resultData: Intent) {
        val captureStartedAt = SystemClock.elapsedRealtime()
        var recorder: AudioRecord? = null
        var projectionCallback: MediaProjection.Callback? = null
        try {
            publish("Starting playback capture…")
            val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val activeProjection = manager.getMediaProjection(resultCode, resultData)
                ?: throw IllegalStateException("Android could not start audio capture.")
            projection = activeProjection
            projectionStopped = false
            projectionCallback = object : MediaProjection.Callback() {
                override fun onStop() {
                    projectionStopped = true
                    try { audioRecord?.stop() } catch (_: IllegalStateException) { }
                }
            }
            activeProjection.registerCallback(projectionCallback, Handler(Looper.getMainLooper()))

            val captureConfig = AudioPlaybackCaptureConfiguration.Builder(activeProjection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .build()
            val audioFormat = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(SOURCE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
                .build()
            val minBuffer = AudioRecord.getMinBufferSize(
                SOURCE_RATE,
                AudioFormat.CHANNEL_IN_STEREO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            if (minBuffer <= 0) throw IllegalStateException("This device does not support playback audio capture.")
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                throw SecurityException("Audio permission was revoked. Grant it again and retry.")
            }

            recorder = AudioRecord.Builder()
                .setAudioFormat(audioFormat)
                .setBufferSizeInBytes(max(minBuffer, SOURCE_RATE * CHANNELS * 2 / 2))
                .setAudioPlaybackCaptureConfig(captureConfig)
                .build()
            if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                throw IllegalStateException("Android could not initialize playback capture.")
            }
            audioRecord = recorder
            recorder.startRecording()
            publish("Listening to playback…")
            val audio = readSample(recorder)
            recorder.stop()
            audioRecord = null

            val wav = toWav16kMono(audio)
            val result = recognize(wav)
            val offset = if (result.isNull("timecode")) null else result.optDouble("timecode").takeIf { it.isFinite() }
            val position = offset?.let { it + (SystemClock.elapsedRealtime() - captureStartedAt) / 1000.0 } ?: -1.0
            publishMatch(result.optString("title"), result.optString("artist"), position)
        } catch (e: Exception) {
            val message = when {
                projectionStopped -> "Audio capture was stopped. Try again and keep InVerse open."
                e.message?.contains("No playback audio", ignoreCase = true) == true ->
                    "No audio was captured. Start music first; the music app may block capture."
                else -> e.message ?: "Song recognition failed. Please try again."
            }
            finishWithError(message)
        } finally {
            try { recorder?.stop() } catch (_: IllegalStateException) { }
            recorder?.release()
            audioRecord = null
            projectionCallback?.let { callback ->
                try { projection?.unregisterCallback(callback) } catch (_: Exception) { }
            }
            projection?.stop()
            projection = null
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
        }
    }

    private fun readSample(recorder: AudioRecord): ByteArray {
        val raw = ByteArrayOutputStream()
        val shortBuffer = ShortArray(4096)
        val startedAt = SystemClock.elapsedRealtime()
        while (SystemClock.elapsedRealtime() - startedAt < CAPTURE_MS) {
            if (projectionStopped) throw IllegalStateException("Audio capture was stopped.")
            val count = recorder.read(shortBuffer, 0, shortBuffer.size, AudioRecord.READ_BLOCKING)
            if (count < 0) throw IllegalStateException("Playback audio could not be read ($count).")
            for (index in 0 until count) {
                val value = shortBuffer[index].toInt()
                raw.write(value and 0xFF)
                raw.write((value shr 8) and 0xFF)
            }
        }
        if (raw.size() < SOURCE_RATE * CHANNELS) {
            throw IllegalStateException("No playback audio was captured.")
        }
        return raw.toByteArray()
    }

    private fun toWav16kMono(source: ByteArray): ByteArray {
        val sourceFrames = source.size / (CHANNELS * 2)
        val ratio = SOURCE_RATE.toDouble() / OUTPUT_RATE
        val outputFrames = floor(sourceFrames / ratio).toInt()
        val pcm = ByteBuffer.allocate(outputFrames * 2).order(ByteOrder.LITTLE_ENDIAN)
        var peak = 0
        for (frame in 0 until outputFrames) {
            val start = floor(frame * ratio).toInt()
            val end = minOf(sourceFrames, max(start + 1, floor((frame + 1) * ratio).toInt()))
            var sum = 0L
            var samples = 0
            for (sourceFrame in start until end) {
                val byteIndex = sourceFrame * CHANNELS * 2
                for (channel in 0 until CHANNELS) {
                    val low = source[byteIndex + channel * 2].toInt() and 0xFF
                    val high = source[byteIndex + channel * 2 + 1].toInt()
                    sum += (high shl 8) or low
                    samples++
                }
            }
            val value = (sum / samples).toInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt())
            peak = max(peak, abs(value))
            pcm.putShort(value.toShort())
        }
        if (peak < MIN_SIGNAL) throw IllegalStateException("No playback audio was captured.")

        val data = pcm.array()
        val wav = ByteBuffer.allocate(44 + data.size).order(ByteOrder.LITTLE_ENDIAN)
        wav.put("RIFF".toByteArray(StandardCharsets.US_ASCII))
        wav.putInt(36 + data.size)
        wav.put("WAVEfmt ".toByteArray(StandardCharsets.US_ASCII))
        wav.putInt(16)
        wav.putShort(1)
        wav.putShort(1)
        wav.putInt(OUTPUT_RATE)
        wav.putInt(OUTPUT_RATE * 2)
        wav.putShort(2)
        wav.putShort(16)
        wav.put("data".toByteArray(StandardCharsets.US_ASCII))
        wav.putInt(data.size)
        wav.put(data)
        return wav.array()
    }

    private fun recognize(wav: ByteArray): JSONObject {
        val base = BuildConfig.API_BASE_URL.trimEnd('/')
        val connection = URL("$base/api/recognize").openConnection() as HttpURLConnection
        connection.requestMethod = "POST"
        connection.connectTimeout = 15_000
        connection.readTimeout = 30_000
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        val body = JSONObject().put("audio_base64", Base64.encodeToString(wav, Base64.NO_WRAP))
            .toString().toByteArray(StandardCharsets.UTF_8)
        connection.setFixedLengthStreamingMode(body.size)
        try {
            connection.outputStream.use { it.write(body) }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val response = stream?.bufferedReader(StandardCharsets.UTF_8)?.use { it.readText() }.orEmpty()
            val payload = if (response.isNotBlank()) JSONObject(response) else JSONObject()
            if (code !in 200..299) {
                throw IllegalStateException(payload.optString("detail", "Recognition service failed ($code)."))
            }
            if (payload.optString("title").isBlank()) throw IllegalStateException("No song match was found.")
            return payload
        } finally {
            connection.disconnect()
        }
    }

    private fun publish(message: String) {
        sendBroadcast(Intent(ACTION_RESULT).setPackage(packageName).putExtra(EXTRA_MESSAGE, message))
    }

    private fun publishMatch(title: String, artist: String, position: Double) {
        sendBroadcast(Intent(ACTION_RESULT).setPackage(packageName)
            .putExtra(EXTRA_SUCCESS, true)
            .putExtra(EXTRA_TITLE, title)
            .putExtra(EXTRA_ARTIST, artist)
            .putExtra(EXTRA_POSITION, position)
            .putExtra(EXTRA_MESSAGE, "Found $title${if (artist.isNotBlank()) " by $artist" else ""}."))
    }

    private fun finishWithError(message: String) {
        publish(message)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun stopRecording() {
        try { audioRecord?.stop() } catch (_: IllegalStateException) { }
        audioRecord?.release()
        audioRecord = null
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, "Song recognition", NotificationManager.IMPORTANCE_LOW)
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    companion object {
        const val ACTION_RESULT = "com.inverse.android.CAPTURE_RESULT"
        const val EXTRA_RESULT_CODE = "projection_result_code"
        const val EXTRA_PROJECTION_DATA = "projection_data"
        const val EXTRA_SUCCESS = "success"
        const val EXTRA_TITLE = "title"
        const val EXTRA_ARTIST = "artist"
        const val EXTRA_POSITION = "position"
        const val EXTRA_MESSAGE = "message"
        private const val CHANNEL_ID = "recognition"
        private const val NOTIFICATION_ID = 24
        private const val SOURCE_RATE = 44_100
        private const val OUTPUT_RATE = 16_000
        private const val CHANNELS = 2
        private const val CAPTURE_MS = 8_000L
        private const val MIN_SIGNAL = 24
        private const val RESULT_OK = -1
    }
}