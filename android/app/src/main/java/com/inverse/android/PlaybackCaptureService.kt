package com.inverse.android

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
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
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max

class PlaybackCaptureService : Service() {
    @Volatile private var audioRecord: AudioRecord? = null
    @Volatile private var projection: MediaProjection? = null
    @Volatile private var projectionStopped = false
    @Volatile private var stopRequested = false
    private val recognitionInFlight = AtomicBoolean(false)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            requestStop()
            return START_NOT_STICKY
        }
        if (captureThread?.isAlive == true) return START_NOT_STICKY

        stopRequested = false
        projectionStopped = false
        createNotificationChannel()
        val notification = buildNotification("Checking playback about every 30 seconds")
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
        val resultData = intent?.let(::projectionData)
        if (resultCode != RESULT_OK || resultData == null) {
            finishWithError("Android did not provide capture permission.")
            return START_NOT_STICKY
        }

        publishStatus("Starting playback sync…", active = true)
        captureThread = Thread({ captureContinuously(resultCode, resultData) }, "InVersePlaybackCapture")
            .apply { start() }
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

    private fun captureContinuously(resultCode: Int, resultData: Intent) {
        var recorder: AudioRecord? = null
        var projectionCallback: MediaProjection.Callback? = null
        try {
            val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val activeProjection = manager.getMediaProjection(resultCode, resultData)
                ?: throw IllegalStateException("Android could not start audio capture.")
            projection = activeProjection
            projectionCallback = object : MediaProjection.Callback() {
                override fun onStop() {
                    projectionStopped = true
                    stopRequested = true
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
            publishStatus("Sync is on. Listening for a song…", active = true)
            updateNotification("Sync active · checking about every 30 seconds")
            captureLoop(recorder)
        } catch (e: Exception) {
            if (!stopRequested && !projectionStopped) {
                publishStatus(e.message ?: "Audio sync stopped unexpectedly.", active = false)
            }
        } finally {
            try { recorder?.stop() } catch (_: IllegalStateException) { }
            recorder?.release()
            audioRecord = null
            projectionCallback?.let { callback ->
                try { projection?.unregisterCallback(callback) } catch (_: Exception) { }
            }
            projection?.stop()
            projection = null
            captureThread = null
            recognitionExecutor.shutdownNow()
            stopForeground(STOP_FOREGROUND_REMOVE)
            if (stopRequested || projectionStopped) publishStatus("Sync stopped.", active = false)
            stopSelf()
        }
    }

    private fun captureLoop(recorder: AudioRecord) {
        val buffer = ShortArray(READ_BUFFER_SHORTS)
        val sampleSize = SOURCE_RATE * CHANNELS * 2 * SAMPLE_MS / 1000
        var sample = ByteArrayOutputStream(sampleSize)
        var sampleStartedAt = 0L
        var nextSampleAt = SystemClock.elapsedRealtime()
        var recordingSample = false

        while (!stopRequested && !projectionStopped) {
            val count = recorder.read(buffer, 0, buffer.size, AudioRecord.READ_BLOCKING)
            if (count < 0) {
                if (stopRequested || projectionStopped) break
                throw IllegalStateException("Playback audio could not be read ($count).")
            }
            val now = SystemClock.elapsedRealtime()
            if (!recordingSample && now >= nextSampleAt && !recognitionInFlight.get()) {
                sample.reset()
                sampleStartedAt = now
                recordingSample = true
            }
            if (!recordingSample) continue

            val remaining = sampleSize - sample.size()
            val shortsToWrite = minOf(count, (remaining + 1) / 2)
            for (index in 0 until shortsToWrite) {
                val value = buffer[index].toInt()
                sample.write(value and 0xFF)
                sample.write((value shr 8) and 0xFF)
            }
            if (sample.size() >= sampleSize) {
                val audio = sample.toByteArray()
                val startedAt = sampleStartedAt
                recordingSample = false
                nextSampleAt = startedAt + SYNC_INTERVAL_MS
                if (recognitionInFlight.compareAndSet(false, true)) {
                    recognizeExecutor(audio, startedAt)
                }
            }
        }
    }

    private fun recognizeExecutor(audio: ByteArray, sampleStartedAt: Long) {
        recognitionExecutor.execute {
            try {
                val result = recognize(toWav16kMono(audio))
                val title = result.optString("title")
                val artist = result.optString("artist")
                val offset = if (result.isNull("timecode")) null else result.optDouble("timecode").takeIf { it.isFinite() }
                val position = offset?.let {
                    it + (SystemClock.elapsedRealtime() - sampleStartedAt) / 1000.0
                } ?: -1.0
                publishMatch(title, artist, position)
                updateNotification("Syncing $title · next check in about 30 seconds")
            } catch (e: Exception) {
                val detail = e.message ?: "No match found."
                publishStatus("Couldn't sync this sample: $detail. Listening continues.", active = true)
            } finally {
                recognitionInFlight.set(false)
            }
        }
    }

    private fun requestStop() {
        stopRequested = true
        try { audioRecord?.stop() } catch (_: IllegalStateException) { }
    }

    private fun buildNotification(message: String): Notification {
        val stopIntent = PendingIntent.getService(
            this,
            STOP_REQUEST_CODE,
            Intent(this, PlaybackCaptureService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("InVerse sync is active")
            .setContentText(message)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Stop sync", stopIntent).build())
            .build()
    }

    private fun updateNotification(message: String) {
        getSystemService(NotificationManager::class.java)
            .notify(NOTIFICATION_ID, buildNotification(message))
    }

    private fun publishStatus(message: String, active: Boolean) {
        sendBroadcast(Intent(ACTION_RESULT).setPackage(packageName)
            .putExtra(EXTRA_MESSAGE, message)
            .putExtra(EXTRA_ACTIVE, active))
    }

    private fun publishMatch(title: String, artist: String, position: Double) {
        sendBroadcast(Intent(ACTION_RESULT).setPackage(packageName)
            .putExtra(EXTRA_SUCCESS, true)
            .putExtra(EXTRA_ACTIVE, true)
            .putExtra(EXTRA_TITLE, title)
            .putExtra(EXTRA_ARTIST, artist)
            .putExtra(EXTRA_POSITION, position)
            .putExtra(EXTRA_MESSAGE, "Synced $title${if (artist.isNotBlank()) " by $artist" else ""}."))
    }

    private fun finishWithError(message: String) {
        publishStatus(message, active = false)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun discardUnusedSampleHelper() {
        val raw = ByteArrayOutputStream()
        val shortBuffer = ShortArray(4096)
        val startedAt = SystemClock.elapsedRealtime()
        while (SystemClock.elapsedRealtime() - startedAt < SAMPLE_MS) {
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