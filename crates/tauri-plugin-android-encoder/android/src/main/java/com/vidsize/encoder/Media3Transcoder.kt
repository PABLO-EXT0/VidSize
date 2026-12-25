package com.vidsize.encoder

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecInfo.CodecProfileLevel
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Size
import android.util.Log
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.ParserException
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.SonicAudioProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.nio.ByteBuffer
import kotlin.math.roundToInt

/** A failure whose message is fit to show to the person using the app. */
class VideoException(message: String) : Exception(message)

data class VideoInfo(
    val fileName: String,
    /** As displayed: an upright video is taller than wide. */
    val width: Int,
    val height: Int,
    val durationSec: Double,
    val sizeBytes: Long,
    val bitrateBps: Long,
    val fps: Double,
    val videoCodec: String,
    val is10Bit: Boolean,
    val isHdr: Boolean,
    val videoStream: Int,
    val hasAudio: Boolean,
    val audioCodec: String?,
    val audioBitrateBps: Long?,
    val audioChannels: Int,
    val audioTracks: Int,
    val subtitleTracks: Int,
)

data class Encoder(val mimeType: String, val isHardware: Boolean)

data class CompressParams(
    val jobId: String,
    val inputPath: String,
    val outputPath: String,
    val codec: String,
    val videoBitrateBps: Long,
    val width: Int? = null,
    val height: Int? = null,
    val startSec: Double? = null,
    val endSec: Double? = null,
    val audio: String = "keep",
    val hdr: String? = null,
)

data class Compressed(val sizeBytes: Long, val videoCodec: String)

data class Published(val uri: String, val sizeBytes: Long)

private const val DAMAGED = "This file is damaged or is not a video"
private const val UNREADABLE =
    "This phone could not open it. If it is stored online, download it first. Otherwise it may be damaged."
private const val NO_VIDEO = "There is no video in this file"
private const val GONE = "The file is no longer there"
private const val NOT_ALLOWED = "VidSize is not allowed to open this file."
private const val DISK_FULL = "The disk is full, so nothing was saved. The original is untouched."

@UnstableApi
class Media3Transcoder(private val context: Context) {

    private class Job(
        val transformer: Transformer,
        val output: File,
        val finish: (Result<Compressed>) -> Unit,
    )

    private val mainHandler = Handler(Looper.getMainLooper())

    /** Touched only on the main thread. */
    private val jobs = HashMap<String, Job>()

    /** Set while the app is closing, so the queue cannot start the next video. */
    private var closed = false

    fun supportedEncoders(): List<Encoder> {
        val wanted = mutableSetOf(MimeTypes.VIDEO_H265, MimeTypes.VIDEO_H264)
        // Before Android 14 an MP4 cannot be written with AV1 inside, whatever the encoder.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) wanted.add(MimeTypes.VIDEO_AV1)
        return MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            .filter { it.isEncoder }
            .flatMap { info ->
                info.supportedTypes.map { it.lowercase() }.filter { it in wanted }.map { Encoder(it, isHardware(info)) }
            }
            .distinct()
    }

    private fun isHardware(info: MediaCodecInfo): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            info.isHardwareAccelerated
        } else {
            val name = info.name.lowercase()
            !name.startsWith("omx.google.") && !name.startsWith("c2.android.") && !name.contains(".sw.")
        }

    fun probe(path: String): VideoInfo {
        val uri = toUri(path)
        val retriever = MediaMetadataRetriever()
        val extractor = MediaExtractor()
        try {
            val (name, size) = nameAndSize(uri)
            retriever.setDataSource(context, uri)
            extractor.setDataSource(context, uri, null)

            var video: MediaFormat? = null
            var videoStream = 0
            var audio: MediaFormat? = null
            var audioTracks = 0
            var subtitleTracks = 0
            for (i in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(i)
                val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
                when {
                    mime.startsWith("video/") -> if (video == null) {
                        video = format
                        videoStream = i
                    }
                    mime.startsWith("audio/") -> {
                        if (audio == null) audio = format
                        audioTracks++
                    }
                    mime.startsWith("text/") || mime.startsWith("application/") -> subtitleTracks++
                }
            }
            val picture = video ?: throw VideoException(NO_VIDEO)

            fun meta(key: Int) = retriever.extractMetadata(key)
            val storedWidth = meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull()
                ?: picture.int(MediaFormat.KEY_WIDTH) ?: 0
            val storedHeight = meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull()
                ?: picture.int(MediaFormat.KEY_HEIGHT) ?: 0
            val rotation = meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
            val sideways = Math.floorMod(rotation, 180) == 90

            var duration = (meta(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L) / 1000.0
            if (duration <= 0.0) duration = measureDuration(extractor, videoStream)
            if (duration < 0.1 || storedWidth <= 0 || storedHeight <= 0) throw VideoException(NO_VIDEO)

            var fps = picture.int(MediaFormat.KEY_FRAME_RATE)?.toDouble() ?: 0.0
            if (fps <= 0.0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val count = meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT)?.toIntOrNull() ?: 0
                fps = count / duration
            }

            var transfer = picture.int(MediaFormat.KEY_COLOR_TRANSFER)
            if (transfer == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                transfer = meta(MediaMetadataRetriever.METADATA_KEY_COLOR_TRANSFER)?.toIntOrNull()
            }
            val isHdr = transfer == MediaFormat.COLOR_TRANSFER_ST2084 || transfer == MediaFormat.COLOR_TRANSFER_HLG
            val mime = picture.getString(MediaFormat.KEY_MIME)!!

            return VideoInfo(
                fileName = name,
                width = if (sideways) storedHeight else storedWidth,
                height = if (sideways) storedWidth else storedHeight,
                durationSec = duration,
                sizeBytes = size,
                bitrateBps = meta(MediaMetadataRetriever.METADATA_KEY_BITRATE)?.toLongOrNull()
                    ?: (size * 8 / duration).toLong(),
                fps = fps,
                videoCodec = shortName(mime),
                is10Bit = isHdr || isTenBit(mime, picture.int(MediaFormat.KEY_PROFILE)),
                isHdr = isHdr,
                videoStream = videoStream,
                hasAudio = audio != null,
                audioCodec = audio?.getString(MediaFormat.KEY_MIME)?.let { shortName(it) },
                audioBitrateBps = audio?.int(MediaFormat.KEY_BIT_RATE)?.toLong()?.takeIf { it > 0 },
                audioChannels = audio?.int(MediaFormat.KEY_CHANNEL_COUNT) ?: 0,
                audioTracks = audioTracks,
                subtitleTracks = subtitleTracks,
            )
        } catch (e: VideoException) {
            throw e
        } catch (e: FileNotFoundException) {
            throw VideoException(GONE)
        } catch (e: SecurityException) {
            throw VideoException(NOT_ALLOWED)
        } catch (e: Exception) {
            Log.w("VidSize", "probe", e)
            // A cloud video that would not download ends up here too.
            throw VideoException(if (uri.scheme == "content") UNREADABLE else DAMAGED)
        } finally {
            retriever.release()
            extractor.release()
        }
    }

    /** Some recordings do not store their length, so step through the picture once. */
    private fun measureDuration(extractor: MediaExtractor, track: Int): Double {
        extractor.selectTrack(track)
        var last = 0L
        while (extractor.sampleTime >= 0) {
            last = maxOf(last, extractor.sampleTime)
            if (!extractor.advance()) break
        }
        return last / 1_000_000.0
    }

    private fun MediaFormat.int(key: String): Int? =
        if (!containsKey(key)) {
            null
        } else {
            try {
                getInteger(key)
            } catch (e: ClassCastException) {
                getFloat(key).roundToInt()
            }
        }

    private fun isTenBit(mime: String, profile: Int?): Boolean = when (mime) {
        MimeTypes.VIDEO_H265 -> profile != null && profile != CodecProfileLevel.HEVCProfileMain &&
            profile != CodecProfileLevel.HEVCProfileMainStill
        MimeTypes.VIDEO_H264 -> profile == CodecProfileLevel.AVCProfileHigh10
        MimeTypes.VIDEO_VP9 -> profile != null && profile >= CodecProfileLevel.VP9Profile2
        MimeTypes.VIDEO_AV1 -> profile != null && profile >= CodecProfileLevel.AV1ProfileMain10
        else -> false
    }

    /** Pictures at the given times, as JPEG data URLs. */
    /** The sound of a stretch, copied into a small MP4 without encoding it again. */
    fun audioClip(path: String, startSec: Double, endSec: Double): String? {
        val extractor = MediaExtractor()
        val out = File.createTempFile("sound", ".m4a", context.cacheDir)
        var muxer: MediaMuxer? = null
        try {
            extractor.setDataSource(context, toUri(path), null)
            val track = (0 until extractor.trackCount).firstOrNull {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: return null
            val format = extractor.getTrackFormat(track)
            extractor.selectTrack(track)
            val writer = MediaMuxer(out.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4).also { muxer = it }
            val to = writer.addTrack(format)
            writer.start()
            val from = (startSec * 1_000_000).toLong()
            extractor.seekTo(from, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
            val buffer = ByteBuffer.allocate(1 shl 20)
            val info = MediaCodec.BufferInfo()
            while (true) {
                val size = extractor.readSampleData(buffer, 0)
                val at = extractor.sampleTime
                if (size < 0 || at > (endSec * 1_000_000).toLong()) break
                if (at >= from) {
                    val flags = if (extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) {
                        MediaCodec.BUFFER_FLAG_KEY_FRAME
                    } else {
                        0
                    }
                    info.set(0, size, at - from, flags)
                    writer.writeSampleData(to, buffer, info)
                }
                extractor.advance()
            }
            writer.stop()
            return "data:audio/mp4;base64," + Base64.encodeToString(out.readBytes(), Base64.NO_WRAP)
        } catch (e: Exception) {
            // Some kinds of sound cannot go into an MP4. The picture is still shown.
            Log.w("VidSize", "audio clip", e)
            return null
        } finally {
            muxer?.release()
            extractor.release()
            out.delete()
        }
    }

    fun frames(
        path: String,
        atSec: DoubleArray,
        width: Int?,
        maxHeight: Int?,
        height: Int? = null,
    ): List<String> {
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(context, toUri(path))
            // The gallery's own picture, asked for at most once, for a phone that hands back black.
            val gallery by lazy { galleryPicture(toUri(path)) }
            return atSec.map { at ->
                val read = readFrame(retriever, at)
                val frame = if (read != null && !Pictures.isBlack(read)) read else {
                    // A copy, because each picture is recycled once it is written.
                    gallery?.takeIf { !Pictures.isBlack(it) }?.let { it.copy(Bitmap.Config.ARGB_8888, false) }
                        ?.also { read?.recycle() }
                        ?: read
                        ?: throw VideoException("That part of the video could not be read")
                }
                val scale = when {
                    width != null -> width.toDouble() / frame.width
                    maxHeight != null -> minOf(1.0, maxHeight.toDouble() / frame.height)
                    else -> 1.0
                }
                val scaled = Bitmap.createScaledBitmap(
                    frame,
                    (frame.width * scale).roundToInt().coerceAtLeast(1),
                    height ?: (frame.height * scale).roundToInt().coerceAtLeast(1),
                    true,
                )
                val bytes = ByteArrayOutputStream()
                scaled.compress(Bitmap.CompressFormat.JPEG, 90, bytes)
                if (scaled !== frame) frame.recycle()
                scaled.recycle()
                "data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
            }
        } catch (e: VideoException) {
            throw e
        } catch (e: SecurityException) {
            throw VideoException(NOT_ALLOWED)
        } catch (e: Exception) {
            throw VideoException("That part of the video could not be read")
        } finally {
            retriever.release()
        }
    }

    /**
     * The frame at [at] seconds. Some phones' decoders give nothing or plain black for an exact
     * moment, so the nearest key frame is tried next, which needs no decoding up to it.
     */
    private fun readFrame(retriever: MediaMetadataRetriever, at: Double): Bitmap? {
        var black: Bitmap? = null
        // Sound can outlast the picture, so step back if nothing is there.
        val tries = sequenceOf(
            at to MediaMetadataRetriever.OPTION_CLOSEST,
            at to MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
            at - 1.5 to MediaMetadataRetriever.OPTION_CLOSEST,
            0.0 to MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
        )
        for ((seconds, option) in tries) {
            val frame = retriever.getFrameAtTime((maxOf(0.0, seconds) * 1_000_000).toLong(), option) ?: continue
            if (!Pictures.isBlack(frame)) return frame.also { black?.recycle() }
            // A video may really be black there; keep one in case nothing better turns up.
            if (black == null) black = frame else frame.recycle()
        }
        return black
    }

    private fun galleryPicture(uri: Uri): Bitmap? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || uri.scheme != "content") return null
        return runCatching { context.contentResolver.loadThumbnail(uri, Size(1280, 1280), null).copy(Bitmap.Config.ARGB_8888, false) }.getOrNull()
    }

    /**
     * Encodes into [CompressParams.outputPath]. Call on any thread; [onProgress] and
     * [onDone] arrive on the main thread, and [onDone] arrives exactly once.
     */
    fun compress(params: CompressParams, onProgress: (Double) -> Unit, onDone: (Result<Compressed>) -> Unit) {
        onMain {
            val output = File(params.outputPath)
            if (closed) {
                onDone(Result.failure(VideoException("Cancelled")))
                return@onMain
            }
            try {
                start(params, output, onProgress, onDone)
            } catch (e: Exception) {
                jobs.remove(params.jobId)
                output.delete()
                onDone(Result.failure(VideoException("This phone could not start on this video: ${e.message}")))
            }
        }
    }

    private fun onMain(work: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) work() else mainHandler.post(work)
    }

    private fun start(
        params: CompressParams,
        output: File,
        onProgress: (Double) -> Unit,
        onDone: (Result<Compressed>) -> Unit,
    ) {
        val videoMime = when (params.codec) {
            "h264" -> MimeTypes.VIDEO_H264
            "av1" -> MimeTypes.VIDEO_AV1
            else -> MimeTypes.VIDEO_H265
        }
        output.parentFile?.mkdirs()
        output.delete()

        val item = MediaItem.Builder().setUri(toUri(params.inputPath))
        if (params.startSec != null || params.endSec != null) {
            val clip = MediaItem.ClippingConfiguration.Builder()
            params.startSec?.let { clip.setStartPositionMs((it * 1000).toLong()) }
            params.endSec?.let { clip.setEndPositionMs((it * 1000).toLong()) }
            item.setClippingConfiguration(clip.build())
        }

        val videoEffects = mutableListOf<Effect>()
        if (params.width != null && params.height != null) {
            videoEffects.add(
                Presentation.createForWidthAndHeight(params.width, params.height, Presentation.LAYOUT_SCALE_TO_FIT),
            )
        }
        // Any processor, even one that changes nothing, makes Transformer encode the sound again.
        val audioProcessors: List<AudioProcessor> =
            if (params.audio == "aac") listOf(SonicAudioProcessor()) else emptyList()
        val edited = EditedMediaItem.Builder(item.build())
            .setEffects(Effects(audioProcessors, videoEffects))
            .setRemoveAudio(params.audio == "mute")
            .build()

        val composition = Composition.Builder(EditedMediaItemSequence(listOf(edited)))
        when (params.hdr) {
            "tonemap" -> composition.setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
            "ignore" -> composition.setHdrMode(Composition.HDR_MODE_EXPERIMENTAL_FORCE_INTERPRET_HDR_AS_SDR)
        }

        // Asking for a bitrate also stops Transformer from copying the picture across untouched.
        val encoders = DefaultEncoderFactory.Builder(context)
            .setRequestedVideoEncoderSettings(
                VideoEncoderSettings.Builder()
                    .setBitrate(params.videoBitrateBps.coerceIn(1L, Int.MAX_VALUE.toLong()).toInt())
                    .build(),
            )
            .build()

        val progress = ProgressHolder()
        lateinit var poll: Runnable
        fun finish(result: Result<Compressed>) {
            mainHandler.removeCallbacks(poll)
            if (result.isFailure) output.delete()
            onDone(result)
        }

        val transformer = Transformer.Builder(context)
            .setVideoMimeType(videoMime)
            .apply { if (params.audio == "aac") setAudioMimeType(MimeTypes.AUDIO_AAC) }
            .setEncoderFactory(encoders)
            .addListener(object : Transformer.Listener {
                override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                    if (jobs.remove(params.jobId) == null) return
                    val codec = shortName(exportResult.videoMimeType ?: videoMime)
                    finish(Result.success(Compressed(output.length(), codec)))
                }

                override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                    if (jobs.remove(params.jobId) == null) return
                    finish(Result.failure(VideoException(explain(exportException))))
                }
            })
            .build()

        poll = Runnable {
            if (jobs[params.jobId]?.transformer !== transformer) return@Runnable
            if (transformer.getProgress(progress) == Transformer.PROGRESS_STATE_AVAILABLE) {
                onProgress(progress.progress / 100.0)
            }
            mainHandler.postDelayed(poll, 250)
        }

        jobs[params.jobId] = Job(transformer, output, ::finish)
        transformer.start(composition.build(), output.absolutePath)
        mainHandler.postDelayed(poll, 250)
    }

    /** Stops a job and removes its file. A job that already ended is left alone. */
    fun cancel(jobId: String) {
        onMain {
            val job = jobs.remove(jobId) ?: return@onMain
            try {
                job.transformer.cancel()
            } catch (e: Exception) {
                // The job is thrown away either way, and this must not take the app down.
                Log.w("VidSize", "cancel", e)
            } finally {
                job.output.delete()
                job.finish(Result.failure(VideoException("Cancelled")))
            }
        }
    }

    /**
     * Stops every job and releases the phone's encoder before returning. Main thread
     * only: the process may be gone as soon as the caller is done.
     */
    fun close() {
        closed = true
        jobs.keys.toList().forEach { cancel(it) }
    }

    fun reopen() = onMain { closed = false }

    private fun explain(error: ExportException): String {
        val causes = generateSequence<Throwable>(error) { it.cause }.take(8).toList()
        return when {
            causes.any { it.message?.contains("ENOSPC") == true } -> DISK_FULL
            error.errorCode == ExportException.ERROR_CODE_IO_FILE_NOT_FOUND ->
                "The original is no longer there. It may have been moved or renamed."
            error.errorCode == ExportException.ERROR_CODE_IO_NO_PERMISSION -> NOT_ALLOWED
            causes.any { it is ParserException } ||
                error.errorCode == ExportException.ERROR_CODE_IO_UNSPECIFIED ||
                error.errorCode == ExportException.ERROR_CODE_DECODING_FAILED ->
                "This file is damaged and could not be read. The original is untouched."
            error.errorCode == ExportException.ERROR_CODE_DECODER_INIT_FAILED ||
                error.errorCode == ExportException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED ->
                "This phone cannot read this kind of video."
            error.errorCode == ExportException.ERROR_CODE_ENCODER_INIT_FAILED ||
                error.errorCode == ExportException.ERROR_CODE_ENCODING_FAILED ||
                error.errorCode == ExportException.ERROR_CODE_ENCODING_FORMAT_UNSUPPORTED ->
                "This phone's encoder could not make this one. Try another codec or 1080p."
            else -> "This phone could not shrink this one: ${error.errorCodeName}"
        }
    }

    /** Copies a finished file into Movies/VidSize. An existing video is never replaced. */
    fun publish(source: File, displayName: String): Published {
        if (!source.isFile) throw VideoException("The new file could not be saved: it is missing")
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                publishScoped(source, displayName)
            } else {
                publishLegacy(source, displayName)
            }
        } catch (e: VideoException) {
            throw e
        } catch (e: Exception) {
            val full = e.message?.contains("ENOSPC") == true
            throw VideoException(if (full) DISK_FULL else "The new file could not be saved: ${e.message}")
        }
    }

    /** MediaStore itself picks a new name when this one is taken. */
    @androidx.annotation.RequiresApi(Build.VERSION_CODES.Q)
    private fun publishScoped(source: File, displayName: String): Published {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Video.Media.DISPLAY_NAME, displayName)
            put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
            put(MediaStore.Video.Media.RELATIVE_PATH, "${Environment.DIRECTORY_MOVIES}/VidSize")
            put(MediaStore.Video.Media.IS_PENDING, 1)
        }
        val collection = MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val item = resolver.insert(collection, values) ?: throw VideoException("The new file could not be saved")
        try {
            resolver.openOutputStream(item)!!.use { out -> source.inputStream().use { it.copyTo(out) } }
            resolver.update(item, ContentValues().apply { put(MediaStore.Video.Media.IS_PENDING, 0) }, null, null)
        } catch (e: Exception) {
            resolver.delete(item, null, null)
            throw e
        }
        return Published(item.toString(), source.length())
    }

    /** Removes a video saved by [publish]. */
    fun discard(uri: String) {
        context.contentResolver.delete(Uri.parse(uri), null, null)
    }

    @Suppress("DEPRECATION")
    private fun publishLegacy(source: File, displayName: String): Published {
        val folder = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES), "VidSize")
        if (!folder.isDirectory && !folder.mkdirs()) throw VideoException("The new file could not be saved")
        // The name comes from whoever sent the video, and must not lead out of the folder.
        val stem = displayName.removeSuffix(".mp4").replace('/', '_').replace('\\', '_')
        val target = generateSequence(1) { it + 1 }
            .map { File(folder, if (it == 1) "$stem.mp4" else "${stem}_$it.mp4") }
            // Creating it claims the name, so two jobs never share one.
            .first { it.createNewFile() }
        try {
            source.copyTo(target, overwrite = true)
            val values = ContentValues().apply {
                put(MediaStore.Video.Media.DISPLAY_NAME, target.name)
                put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                put(MediaStore.Video.Media.DATA, target.absolutePath)
            }
            val item = context.contentResolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw VideoException("The new file could not be saved")
            return Published(item.toString(), target.length())
        } catch (e: Exception) {
            target.delete()
            throw e
        }
    }

    private fun toUri(path: String): Uri =
        if (path.startsWith("content://") || path.startsWith("file://")) Uri.parse(path) else Uri.fromFile(File(path))

    private fun nameAndSize(uri: Uri): Pair<String, Long> {
        if (uri.scheme != "content") {
            val file = File(uri.path!!)
            if (!file.isFile) throw FileNotFoundException()
            return file.name to file.length()
        }
        var name: String? = null
        var size: Long? = null
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
            ?.use { cursor ->
                if (cursor.moveToFirst()) {
                    name = cursor.getString(0)
                    if (!cursor.isNull(1)) size = cursor.getLong(1)
                }
            }
        // Opening it also proves it is still there.
        val length = context.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize }
            ?: throw FileNotFoundException()
        return (name ?: "video.mp4") to (size?.takeIf { it > 0 } ?: length)
    }

    private fun shortName(mime: String): String = when (mime.lowercase()) {
        MimeTypes.VIDEO_H265 -> "hevc"
        MimeTypes.VIDEO_H264 -> "h264"
        MimeTypes.VIDEO_AV1 -> "av1"
        MimeTypes.VIDEO_VP9 -> "vp9"
        MimeTypes.VIDEO_VP8 -> "vp8"
        MimeTypes.AUDIO_AAC -> "aac"
        MimeTypes.AUDIO_MPEG -> "mp3"
        MimeTypes.AUDIO_RAW -> "pcm"
        else -> mime.substringAfter('/').lowercase()
    }
}
