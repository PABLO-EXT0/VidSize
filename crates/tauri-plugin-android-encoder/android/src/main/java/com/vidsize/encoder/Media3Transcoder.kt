package com.vidsize.encoder

import android.content.ContentValues
import android.content.Context
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.TransformationRequest
import androidx.media3.transformer.Transformer
import java.io.File
import java.io.FileInputStream
import java.util.concurrent.ConcurrentHashMap

data class ProbeResult(
    val path: String,
    val fileName: String,
    val width: Int,
    val height: Int,
    val durationSec: Double,
    val bitrateBps: Long,
    val codec: String,
    val rotation: Int,
    val sizeBytes: Long,
    val fps: Double,
    val hasAudio: Boolean,
    val audioCodec: String?,
    val audioBitrateBps: Long?,
)

data class SupportedEncoderInfo(
    val name: String,
    val mimeType: String,
    val isHardware: Boolean,
    val maxWidth: Int?,
    val maxHeight: Int?,
)

data class SupportedEncodersResult(
    val hasHevc: Boolean,
    val hasH264: Boolean,
    val hasAv1: Boolean,
    val encoders: List<SupportedEncoderInfo>,
)

data class CompressParams(
    val jobId: String,
    val inputPath: String,
    val codec: String,
    val targetBitrateBps: Long?,
    val targetHeight: Int?,
    val trimStartSec: Double?,
    val trimEndSec: Double?,
    val audioMode: String,
    val outputName: String?,
)

data class CompressResult(
    val jobId: String,
    val outputUri: String,
    val outputPath: String,
    val outputSizeBytes: Long,
    val durationSec: Double,
    val width: Int,
    val height: Int,
    val codec: String,
)

data class ProgressUpdate(
    val jobId: String,
    val progressPct: Double,
    val state: String,
    val elapsedMs: Long,
)

private class ActiveJob(
    val transformer: Transformer,
    val tempFile: File,
    val stopProgressPolling: () -> Unit,
)

@UnstableApi
class Media3Transcoder(private val context: Context) {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val activeJobs = ConcurrentHashMap<String, ActiveJob>()

    fun probeVideo(rawPath: String): ProbeResult {
        val uri = toUri(rawPath)
        val retriever = MediaMetadataRetriever()
        val extractor = MediaExtractor()

        try {
            if (uri.scheme == "content" || uri.scheme == "file") {
                retriever.setDataSource(context, uri)
                extractor.setDataSource(context, uri, null)
            } else {
                retriever.setDataSource(rawPath)
                extractor.setDataSource(rawPath)
            }

            val width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
                ?.toIntOrNull() ?: 0
            val height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
                ?.toIntOrNull() ?: 0
            val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toLongOrNull() ?: 0L
            val bitrateBps = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)
                ?.toLongOrNull() ?: 0L
            val rotation = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)
                ?.toIntOrNull() ?: 0
            val mimeType = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE)
            val hasAudioMeta = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO)

            var videoCodec = mimeType ?: "unknown"
            var fps = 0.0
            var hasAudio = hasAudioMeta.equals("yes", ignoreCase = true)
            var audioCodec: String? = null
            var audioBitrateBps: Long? = null

            for (i in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(i)
                val trackMime = format.getString(MediaFormat.KEY_MIME) ?: continue
                if (trackMime.startsWith("video/")) {
                    videoCodec = normalizeCodecName(trackMime)
                    if (format.containsKey(MediaFormat.KEY_FRAME_RATE)) {
                        fps = try {
                            format.getInteger(MediaFormat.KEY_FRAME_RATE).toDouble()
                        } catch (_: Exception) {
                            try {
                                format.getFloat(MediaFormat.KEY_FRAME_RATE).toDouble()
                            } catch (_: Exception) {
                                0.0
                            }
                        }
                    }
                } else if (trackMime.startsWith("audio/")) {
                    hasAudio = true
                    audioCodec = normalizeCodecName(trackMime)
                    if (format.containsKey(MediaFormat.KEY_BIT_RATE)) {
                        audioBitrateBps = format.getInteger(MediaFormat.KEY_BIT_RATE).toLong()
                    }
                }
            }

            if (fps <= 0.0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val frameCount = retriever
                    .extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT)
                    ?.toDoubleOrNull()
                if (frameCount != null && frameCount > 0 && durationMs > 0) {
                    fps = frameCount / (durationMs / 1000.0)
                }
            }

            val sizeBytes = resolveSizeBytes(uri, rawPath)
            val fileName = resolveFileName(uri, rawPath)

            return ProbeResult(
                path = rawPath,
                fileName = fileName,
                width = width,
                height = height,
                durationSec = durationMs / 1000.0,
                bitrateBps = bitrateBps,
                codec = videoCodec,
                rotation = rotation,
                sizeBytes = sizeBytes,
                fps = fps,
                hasAudio = hasAudio,
                audioCodec = audioCodec,
                audioBitrateBps = audioBitrateBps,
            )
        } finally {
            try {
                extractor.release()
            } catch (_: Exception) {
            }
            try {
                retriever.release()
            } catch (_: Exception) {
            }
        }
    }

    fun getSupportedEncoders(): SupportedEncodersResult {
        val codecList = MediaCodecList(MediaCodecList.ALL_CODECS)
        val trackedMimes = setOf(
            MimeTypes.VIDEO_H265,
            MimeTypes.VIDEO_H264,
            MimeTypes.VIDEO_AV1,
        )
        val encoders = mutableListOf<SupportedEncoderInfo>()
        var hasHevc = false
        var hasH264 = false
        var hasAv1 = false

        for (info in codecList.codecInfos) {
            if (!info.isEncoder) continue
            val isHardware = isHardwareCodec(info)

            for (mime in info.supportedTypes) {
                val lowerMime = mime.lowercase()
                if (lowerMime !in trackedMimes) continue

                val videoCaps = try {
                    info.getCapabilitiesForType(mime).videoCapabilities
                } catch (_: Exception) {
                    null
                }

                encoders.add(
                    SupportedEncoderInfo(
                        name = info.name,
                        mimeType = lowerMime,
                        isHardware = isHardware,
                        maxWidth = videoCaps?.supportedWidths?.upper,
                        maxHeight = videoCaps?.supportedHeights?.upper,
                    )
                )

                if (isHardware) {
                    when (lowerMime) {
                        MimeTypes.VIDEO_H265 -> hasHevc = true
                        MimeTypes.VIDEO_H264 -> hasH264 = true
                        MimeTypes.VIDEO_AV1 -> hasAv1 = true
                    }
                }
            }
        }

        return SupportedEncodersResult(
            hasHevc = hasHevc,
            hasH264 = hasH264,
            hasAv1 = hasAv1,
            encoders = encoders,
        )
    }

    fun compressVideo(
        params: CompressParams,
        onProgress: (ProgressUpdate) -> Unit,
        onSuccess: (CompressResult) -> Unit,
        onError: (Throwable) -> Unit,
    ) {
        val targetMime = when (params.codec.lowercase()) {
            "h264", "avc", MimeTypes.VIDEO_H264 -> MimeTypes.VIDEO_H264
            "av1", "av01", MimeTypes.VIDEO_AV1 -> MimeTypes.VIDEO_AV1
            else -> MimeTypes.VIDEO_H265
        }
        val shortCodecName = normalizeCodecName(targetMime)

        val inputUri = toUri(params.inputPath)
        val mediaItemBuilder = MediaItem.Builder().setUri(inputUri)

        val startMs = params.trimStartSec?.takeIf { it > 0.0 }?.times(1000.0)?.toLong()
        val endMs = params.trimEndSec?.takeIf { it > 0.0 }?.times(1000.0)?.toLong()
        if (startMs != null || endMs != null) {
            val clipBuilder = MediaItem.ClippingConfiguration.Builder()
            if (startMs != null) clipBuilder.setStartPositionMs(startMs)
            if (endMs != null) clipBuilder.setEndPositionMs(endMs)
            mediaItemBuilder.setClippingConfiguration(clipBuilder.build())
        }

        val videoEffects = mutableListOf<Effect>()
        val targetHeight = params.targetHeight
        if (targetHeight != null && targetHeight > 0) {
            videoEffects.add(Presentation.createForHeight(targetHeight))
        }

        val editedItemBuilder = EditedMediaItem.Builder(mediaItemBuilder.build())
            .setEffects(Effects(emptyList(), videoEffects))

        val requestBuilder = TransformationRequest.Builder()
            .setVideoMimeType(targetMime)

        when (params.audioMode.lowercase()) {
            "mute" -> editedItemBuilder.setRemoveAudio(true)
            "compress" -> requestBuilder.setAudioMimeType(MimeTypes.AUDIO_AAC)
            else -> { /* Keep original audio track where compatible */ }
        }

        val tempDir = File(context.cacheDir, "vidsize_tmp").apply { mkdirs() }
        val safeName = buildOutputFileName(params.inputPath, params.outputName, shortCodecName)
        val tempFile = File(tempDir, "${params.jobId}_$safeName")
        if (tempFile.exists()) tempFile.delete()

        val startClock = SystemClock.elapsedRealtime()
        val progressHolder = ProgressHolder()
        var pollingStopped = false

        val listener = object : Transformer.Listener {
            override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                pollingStopped = true
                activeJobs.remove(params.jobId)?.stopProgressPolling?.invoke()

                try {
                    val saved = saveToMoviesVidSize(tempFile, safeName)
                    val outSize = if (tempFile.exists()) tempFile.length() else 0L
                    tempFile.delete()

                    onProgress(
                        ProgressUpdate(
                            jobId = params.jobId,
                            progressPct = 100.0,
                            state = "completed",
                            elapsedMs = SystemClock.elapsedRealtime() - startClock,
                        )
                    )

                    onSuccess(
                        CompressResult(
                            jobId = params.jobId,
                            outputUri = saved.first,
                            outputPath = saved.second,
                            outputSizeBytes = outSize,
                            durationSec = exportResult.durationMs / 1000.0,
                            width = exportResult.width,
                            height = exportResult.height,
                            codec = shortCodecName,
                        )
                    )
                } catch (e: Exception) {
                    tempFile.delete()
                    onError(e)
                }
            }

            override fun onError(
                composition: Composition,
                exportResult: ExportResult,
                exportException: ExportException,
            ) {
                pollingStopped = true
                activeJobs.remove(params.jobId)?.stopProgressPolling?.invoke()
                tempFile.delete()
                onError(exportException)
            }
        }

        mainHandler.post {
            try {
                val transformer = Transformer.Builder(context)
                    .setTransformationRequest(requestBuilder.build())
                    .addListener(listener)
                    .build()

                val progressRunnable = object : Runnable {
                    override fun run() {
                        if (pollingStopped) return
                        val state = transformer.getProgress(progressHolder)
                        val pct = when (state) {
                            Transformer.PROGRESS_STATE_AVAILABLE -> progressHolder.progress.toDouble()
                            else -> 0.0
                        }
                        onProgress(
                            ProgressUpdate(
                                jobId = params.jobId,
                                progressPct = pct.coerceIn(0.0, 99.9),
                                state = when (state) {
                                    Transformer.PROGRESS_STATE_AVAILABLE -> "encoding"
                                    Transformer.PROGRESS_STATE_WAITING_FOR_AVAILABILITY -> "preparing"
                                    else -> "running"
                                },
                                elapsedMs = SystemClock.elapsedRealtime() - startClock,
                            )
                        )
                        if (!pollingStopped) {
                            mainHandler.postDelayed(this, 250L)
                        }
                    }
                }

                val stopPolling: () -> Unit = {
                    pollingStopped = true
                    mainHandler.removeCallbacks(progressRunnable)
                }

                activeJobs[params.jobId] = ActiveJob(transformer, tempFile, stopPolling)
                transformer.start(editedItemBuilder.build(), tempFile.absolutePath)
                mainHandler.post(progressRunnable)
            } catch (e: Exception) {
                pollingStopped = true
                activeJobs.remove(params.jobId)
                tempFile.delete()
                onError(e)
            }
        }
    }

    fun cancelCompression(jobId: String): Boolean {
        val job = activeJobs.remove(jobId) ?: return false
        job.stopProgressPolling()
        mainHandler.post {
            try {
                job.transformer.cancel()
            } catch (_: Exception) {
            } finally {
                job.tempFile.delete()
            }
        }
        return true
    }

    private fun saveToMoviesVidSize(sourceFile: File, displayName: String): Pair<String, String> {
        val resolver = context.contentResolver
        val relativePath = "${Environment.DIRECTORY_MOVIES}/VidSize"

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Video.Media.DISPLAY_NAME, displayName)
                put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                put(MediaStore.Video.Media.RELATIVE_PATH, relativePath)
                put(MediaStore.Video.Media.IS_PENDING, 1)
            }

            val collection = MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            val itemUri = resolver.insert(collection, values)
                ?: throw IllegalStateException("Failed to create MediaStore entry in $relativePath")

            try {
                resolver.openOutputStream(itemUri)?.use { output ->
                    FileInputStream(sourceFile).use { input ->
                        input.copyTo(output)
                    }
                } ?: throw IllegalStateException("Failed to open output stream for $itemUri")

                values.clear()
                values.put(MediaStore.Video.Media.IS_PENDING, 0)
                resolver.update(itemUri, values, null, null)

                return itemUri.toString() to "$relativePath/$displayName"
            } catch (e: Exception) {
                resolver.delete(itemUri, null, null)
                throw e
            }
        } else {
            @Suppress("DEPRECATION")
            val moviesDir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
                "VidSize",
            ).apply { mkdirs() }
            val destFile = resolveUniqueFile(moviesDir, displayName)
            sourceFile.copyTo(destFile, overwrite = false)

            val values = ContentValues().apply {
                put(MediaStore.Video.Media.DISPLAY_NAME, destFile.name)
                put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                @Suppress("DEPRECATION")
                put(MediaStore.Video.Media.DATA, destFile.absolutePath)
            }
            val inserted = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
            return (inserted?.toString() ?: Uri.fromFile(destFile).toString()) to destFile.absolutePath
        }
    }

    private fun resolveUniqueFile(dir: File, fileName: String): File {
        var candidate = File(dir, fileName)
        if (!candidate.exists()) return candidate
        val base = fileName.substringBeforeLast('.')
        val ext = fileName.substringAfterLast('.', "mp4")
        var counter = 1
        while (candidate.exists()) {
            candidate = File(dir, "${base}_$counter.$ext")
            counter++
        }
        return candidate
    }

    private fun buildOutputFileName(inputPath: String, requested: String?, codec: String): String {
        if (!requested.isNullOrBlank()) {
            return if (requested.endsWith(".mp4", ignoreCase = true)) requested else "$requested.mp4"
        }
        val rawName = resolveFileName(toUri(inputPath), inputPath)
        val stem = rawName.substringBeforeLast('.').ifBlank { "video" }
        return "${stem}_vidsize_${codec}.mp4"
    }

    private fun toUri(rawPath: String): Uri {
        return if (rawPath.startsWith("content://") || rawPath.startsWith("file://")) {
            Uri.parse(rawPath)
        } else {
            Uri.fromFile(File(rawPath))
        }
    }

    private fun resolveFileName(uri: Uri, rawPath: String): String {
        if (uri.scheme == "content") {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (idx >= 0) {
                            cursor.getString(idx)?.takeIf { it.isNotBlank() }?.let { return it }
                        }
                    }
                }
        }
        return File(rawPath).name.ifBlank { "video.mp4" }
    }

    private fun resolveSizeBytes(uri: Uri, rawPath: String): Long {
        if (uri.scheme == "content") {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)
                ?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(OpenableColumns.SIZE)
                        if (idx >= 0 && !cursor.isNull(idx)) {
                            return cursor.getLong(idx)
                        }
                    }
                }
        }
        val file = File(uri.path ?: rawPath)
        return if (file.exists()) file.length() else 0L
    }

    private fun isHardwareCodec(info: MediaCodecInfo): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            info.isHardwareAccelerated && !info.isSoftwareOnly
        } else {
            val lower = info.name.lowercase()
            !lower.startsWith("omx.google.") &&
                !lower.startsWith("c2.android.") &&
                !lower.contains(".sw.")
        }
    }

    private fun normalizeCodecName(mime: String): String = when (mime.lowercase()) {
        MimeTypes.VIDEO_H265 -> "hevc"
        MimeTypes.VIDEO_H264 -> "h264"
        MimeTypes.VIDEO_AV1 -> "av1"
        MimeTypes.AUDIO_AAC -> "aac"
        MimeTypes.AUDIO_OPUS -> "opus"
        else -> mime.substringAfter('/')
    }
}
