package com.vidsize.encoder

import android.graphics.Color
import android.graphics.Bitmap
import android.media.MediaCodec
import android.media.MediaCodecInfo.CodecCapabilities
import android.media.MediaCodecInfo.CodecProfileLevel
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import android.util.Base64
import android.graphics.BitmapFactory
import androidx.media3.common.util.UnstableApi
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.nio.ByteBuffer
import java.util.Random
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.sin
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

private const val SECONDS = 3
private const val FPS = 30
private const val SAMPLE_RATE = 44_100

@UnstableApi
@RunWith(AndroidJUnit4::class)
class Media3TranscoderTest {

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val transcoder = Media3Transcoder(context)
    private val folder = File(context.cacheDir, "transcoder-test")

    /**
     * Stored 512x288 and turned a quarter, so it plays as 288x512. The emulator's
     * H.265 encoder takes nothing over 512 pixels a side.
     */
    private val clip = File(folder, "clip.mp4")

    @Before
    fun makeClip() {
        folder.deleteRecursively()
        folder.mkdirs()
        writeClip(clip, 512, 288, rotation = 90)
    }

    @After
    fun tidy() {
        folder.deleteRecursively()
    }

    /** The entry to delete is the one that was picked, even beside an identical twin. */
    @Test
    fun theOriginalIsFoundInTheLibrary() {
        assumeTrue(Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
        val first = Uri.parse(transcoder.publish(clip, "vidsize-twin.mp4").uri)
        val second = Uri.parse(transcoder.publish(clip, "vidsize-twin.mp4").uri)
        try {
            for (picked in listOf(first, second)) {
                val found = LibraryVideo.find(context.contentResolver, picked, clip.length())
                assertEquals(picked.lastPathSegment, found.lastPathSegment)
            }
            assertThrows(VideoException::class.java) {
                LibraryVideo.find(context.contentResolver, first, clip.length() + 1)
            }
        } finally {
            transcoder.discard(first.toString())
            transcoder.discard(second.toString())
        }
    }

    @Test
    fun probeReportsTheDisplayedSize() {
        val info = transcoder.probe(Uri.fromFile(clip).toString())
        assertEquals(288, info.width)
        assertEquals(512, info.height)
        assertEquals(SECONDS.toDouble(), info.durationSec, 0.2)
        assertEquals("h264", info.videoCodec)
        assertEquals("aac", info.audioCodec)
        assertEquals(1, info.audioTracks)
        assertEquals(clip.length(), info.sizeBytes)
        assertFalse(info.isHdr)
    }

    @Test
    fun aBlackPictureIsToldFromADarkOne() {
        val picture = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.BLACK) }
        assertTrue(Pictures.isBlack(picture))
        picture.eraseColor(Color.rgb(40, 30, 20))
        assertFalse(Pictures.isBlack(picture))
    }

    @Test
    fun framesAreUprightAndNoTallerThanAsked() {
        val frame = transcoder.frames(clip.path, doubleArrayOf(1.0), width = null, maxHeight = 320).single()
        val bytes = Base64.decode(frame.substringAfter("base64,"), Base64.DEFAULT)
        val picture = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        assertEquals(320, picture.height)
        assertEquals(180, picture.width)
    }

    @Test
    fun aLowBitrateMakesASmallerFileOfTheSameLength() {
        for (codec in listOf("h264", "hevc", "av1")) {
            val output = File(folder, "$codec.mp4")
            val done = compress(params(output, codec)).getOrThrow()
            assertEquals(codec, done.videoCodec)
            assertEquals(output.length(), done.sizeBytes)
            assertTrue("${done.sizeBytes} of ${clip.length()}", done.sizeBytes < clip.length() / 2)
            val info = transcoder.probe(output.path)
            assertEquals(288, info.width)
            assertEquals(512, info.height)
            assertEquals(SECONDS.toDouble(), info.durationSec, 0.3)
            assertTrue(info.hasAudio)
        }
    }

    @Test
    fun shrinkingAnUprightClipKeepsItsShape() {
        val output = File(folder, "small.mp4")
        compress(params(output).copy(width = 144, height = 256)).getOrThrow()
        val info = transcoder.probe(output.path)
        assertEquals(144, info.width)
        assertEquals(256, info.height)
    }

    @Test
    fun trimMuteAndReencodedSound() {
        val trimmed = File(folder, "trim.mp4")
        compress(params(trimmed).copy(startSec = 0.5, endSec = 2.0, audio = "mute")).getOrThrow()
        val info = transcoder.probe(trimmed.path)
        assertEquals(1.5, info.durationSec, 0.25)
        assertFalse(info.hasAudio)

        val again = File(folder, "aac.mp4")
        compress(params(again).copy(audio = "aac")).getOrThrow()
        assertEquals("aac", transcoder.probe(again.path).audioCodec)
    }

    @Test
    fun cancelLeavesNoFile() {
        val output = File(folder, "cancelled.mp4")
        val job = params(output)
        val result = compress(job) { transcoder.cancel(job.jobId) }
        assertTrue(result.isFailure)
        assertFalse(output.exists())
    }

    @Test
    fun closingStopsTheEncodeAndStartsNoMore() {
        val running = File(folder, "running.mp4")
        val result = compress(params(running)) {
            InstrumentationRegistry.getInstrumentation().runOnMainSync { transcoder.close() }
        }
        assertEquals("Cancelled", result.exceptionOrNull()?.message)
        assertFalse(running.exists())

        val next = File(folder, "next.mp4")
        assertTrue(compress(params(next)).isFailure)
        assertFalse(next.exists())

        transcoder.reopen()
        compress(params(next)).getOrThrow()
    }

    @Test
    fun rubbishIsAnError() {
        val rubbish = File(folder, "rubbish.mp4").apply { writeBytes(ByteArray(200_000).also { Random(1).nextBytes(it) }) }
        assertThrows(VideoException::class.java) { transcoder.probe(rubbish.path) }
        val output = File(folder, "from-rubbish.mp4")
        val result = compress(params(output).copy(inputPath = rubbish.path))
        assertTrue(result.exceptionOrNull() is VideoException)
        assertFalse(output.exists())
    }

    @Test
    fun publishingTwiceKeepsBothFiles() {
        val name = "vidsize-test-${System.nanoTime()}.mp4"
        val first = transcoder.publish(clip, name)
        val second = transcoder.publish(clip, name)
        try {
            assertNotEquals(first.uri, second.uri)
            assertNotEquals(transcoder.probe(first.uri).fileName, transcoder.probe(second.uri).fileName)
            assertEquals(clip.length(), transcoder.probe(second.uri).sizeBytes)
            transcoder.discard(second.uri)
            assertThrows(VideoException::class.java) { transcoder.probe(second.uri) }
        } finally {
            transcoder.discard(first.uri)
        }
    }

    private fun params(output: File, codec: String = "h264") = CompressParams(
        jobId = output.name,
        inputPath = clip.path,
        outputPath = output.path,
        codec = codec,
        videoBitrateBps = 500_000,
    )

    private fun compress(params: CompressParams, afterStart: () -> Unit = {}): Result<Compressed> {
        val ended = CountDownLatch(1)
        var result: Result<Compressed>? = null
        transcoder.compress(params, onProgress = {}) {
            result = it
            ended.countDown()
        }
        afterStart()
        assertTrue("the encode never ended", ended.await(5, TimeUnit.MINUTES))
        return result!!
    }

    /** Moving noise at a high bitrate, so there is plenty to squeeze out, plus a tone. */
    private fun writeClip(file: File, width: Int, height: Int, rotation: Int) {
        val video = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, CodecCapabilities.COLOR_FormatYUV420Flexible)
            setInteger(MediaFormat.KEY_BIT_RATE, 8_000_000)
            setInteger(MediaFormat.KEY_FRAME_RATE, FPS)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
        }
        val audio = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, SAMPLE_RATE, 1).apply {
            setInteger(MediaFormat.KEY_AAC_PROFILE, CodecProfileLevel.AACObjectLC)
            setInteger(MediaFormat.KEY_BIT_RATE, 96_000)
        }
        val random = Random(7)
        val noise = ByteArray(width + 64).also { random.nextBytes(it) }
        val pictures = encode(video, FPS * SECONDS) { codec, index, frame ->
            val image = codec.getInputImage(index)!!
            for ((p, plane) in image.planes.withIndex()) {
                val w = if (p == 0) width else width / 2
                val h = if (p == 0) height else height / 2
                for (y in 0 until h) {
                    for (x in 0 until w) {
                        val value = if (p == 0) noise[(x + y * 7 + frame * 3) % noise.size] else 128.toByte()
                        plane.buffer.put(y * plane.rowStride + x * plane.pixelStride, value)
                    }
                }
            }
            (width * height * 3 / 2) to frame * 1_000_000L / FPS
        }
        var sample = 0
        val sound = encode(audio, SAMPLE_RATE * SECONDS / 1024) { codec, index, _ ->
            val buffer = codec.getInputBuffer(index)!!
            buffer.clear()
            val time = sample * 1_000_000L / SAMPLE_RATE
            repeat(1024) {
                buffer.putShort((sin(sample++ * 0.0627) * 8000).toInt().toShort().let(java.lang.Short::reverseBytes))
            }
            2048 to time
        }

        val muxer = MediaMuxer(file.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        muxer.setOrientationHint(rotation)
        val tracks = listOf(pictures, sound).map { muxer.addTrack(it.format) to it }
        muxer.start()
        for ((track, encoded) in tracks) {
            encoded.samples.forEach { (data, info) -> muxer.writeSampleData(track, data, info) }
        }
        muxer.stop()
        muxer.release()
    }

    private class Encoded(val format: MediaFormat, val samples: List<Pair<ByteBuffer, MediaCodec.BufferInfo>>)

    /** [fill] puts input number n into a buffer and returns its size and time. */
    private fun encode(format: MediaFormat, inputs: Int, fill: (MediaCodec, Int, Int) -> Pair<Int, Long>): Encoded {
        val codec = MediaCodec.createEncoderByType(format.getString(MediaFormat.KEY_MIME)!!)
        codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        codec.start()
        val samples = mutableListOf<Pair<ByteBuffer, MediaCodec.BufferInfo>>()
        var outputFormat: MediaFormat? = null
        var fed = 0
        var lastTime = -1L
        val info = MediaCodec.BufferInfo()
        while (true) {
            if (fed <= inputs) {
                val index = codec.dequeueInputBuffer(10_000)
                if (index >= 0) {
                    if (fed == inputs) {
                        codec.queueInputBuffer(index, 0, 0, lastTime + 1, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                    } else {
                        val (size, time) = fill(codec, index, fed)
                        lastTime = time
                        codec.queueInputBuffer(index, 0, size, time, 0)
                    }
                    fed++
                }
            }
            val index = codec.dequeueOutputBuffer(info, 10_000)
            if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) outputFormat = codec.outputFormat
            if (index < 0) continue
            if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                val data = codec.getOutputBuffer(index)!!
                data.position(info.offset)
                data.limit(info.offset + info.size)
                val copy = ByteBuffer.allocate(info.size).put(data)
                copy.flip()
                val kept = MediaCodec.BufferInfo()
                // The muxer wants times that only go forward.
                val after = samples.lastOrNull()?.second?.presentationTimeUs ?: -1L
                kept.set(0, info.size, maxOf(abs(info.presentationTimeUs), after + 1), info.flags)
                samples.add(copy to kept)
            }
            val ended = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
            codec.releaseOutputBuffer(index, false)
            if (ended) break
        }
        codec.stop()
        codec.release()
        return Encoded(outputFormat!!, samples)
    }
}
