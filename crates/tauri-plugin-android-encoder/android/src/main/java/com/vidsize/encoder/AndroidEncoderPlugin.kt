package com.vidsize.encoder

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.media3.common.util.UnstableApi
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.util.concurrent.Executors

@InvokeArg
class ProbeVideoArgs {
    lateinit var path: String
}

@InvokeArg
class CompressVideoArgs {
    lateinit var jobId: String
    lateinit var inputPath: String
    var codec: String? = null
    var targetBitrateBps: Long? = null
    var targetHeight: Int? = null
    var trimStartSec: Double? = null
    var trimEndSec: Double? = null
    var audioMode: String? = null
    var outputName: String? = null
}

@InvokeArg
class CancelCompressionArgs {
    lateinit var jobId: String
}

@InvokeArg
class InstallVerifiedApkArgs {
    lateinit var apkPath: String
}

@UnstableApi
@TauriPlugin
class AndroidEncoderPlugin(private val activity: Activity) : Plugin(activity) {

    private val transcoder by lazy { Media3Transcoder(activity.applicationContext) }
    private val ioExecutor = Executors.newSingleThreadExecutor()

    @Command
    fun probeVideo(invoke: Invoke) {
        val args = invoke.parseArgs(ProbeVideoArgs::class.java)
        ioExecutor.execute {
            try {
                val info = transcoder.probeVideo(args.path)
                val ret = JSObject().apply {
                    put("path", info.path)
                    put("fileName", info.fileName)
                    put("width", info.width)
                    put("height", info.height)
                    put("durationSec", info.durationSec)
                    put("bitrateBps", info.bitrateBps)
                    put("codec", info.codec)
                    put("rotation", info.rotation)
                    put("sizeBytes", info.sizeBytes)
                    put("fps", info.fps)
                    put("hasAudio", info.hasAudio)
                    if (info.audioCodec != null) put("audioCodec", info.audioCodec)
                    if (info.audioBitrateBps != null) put("audioBitrateBps", info.audioBitrateBps)
                }
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject("Failed to probe video: ${e.message ?: e::class.java.simpleName}")
            }
        }
    }

    @Command
    fun getSupportedEncoders(invoke: Invoke) {
        ioExecutor.execute {
            try {
                val result = transcoder.getSupportedEncoders()
                val encoderArray = JSArray()
                for (enc in result.encoders) {
                    val obj = JSObject().apply {
                        put("name", enc.name)
                        put("mimeType", enc.mimeType)
                        put("isHardware", enc.isHardware)
                        if (enc.maxWidth != null) put("maxWidth", enc.maxWidth)
                        if (enc.maxHeight != null) put("maxHeight", enc.maxHeight)
                    }
                    encoderArray.put(obj)
                }
                val ret = JSObject().apply {
                    put("hasHevc", result.hasHevc)
                    put("hasH264", result.hasH264)
                    put("hasAv1", result.hasAv1)
                    put("encoders", encoderArray)
                }
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject("Failed to query encoders: ${e.message ?: e::class.java.simpleName}")
            }
        }
    }

    @Command
    fun compressVideo(invoke: Invoke) {
        val args = invoke.parseArgs(CompressVideoArgs::class.java)
        val params = CompressParams(
            jobId = args.jobId,
            inputPath = args.inputPath,
            codec = args.codec ?: "hevc",
            targetBitrateBps = args.targetBitrateBps,
            targetHeight = args.targetHeight,
            trimStartSec = args.trimStartSec,
            trimEndSec = args.trimEndSec,
            audioMode = args.audioMode ?: "keep",
            outputName = args.outputName,
        )

        transcoder.compressVideo(
            params = params,
            onProgress = { update ->
                val event = JSObject().apply {
                    put("jobId", update.jobId)
                    put("progressPct", update.progressPct)
                    put("state", update.state)
                    put("elapsedMs", update.elapsedMs)
                }
                trigger("compressionProgress", event)
            },
            onSuccess = { result ->
                val ret = JSObject().apply {
                    put("jobId", result.jobId)
                    put("outputUri", result.outputUri)
                    put("outputPath", result.outputPath)
                    put("outputSizeBytes", result.outputSizeBytes)
                    put("durationSec", result.durationSec)
                    put("width", result.width)
                    put("height", result.height)
                    put("codec", result.codec)
                }
                invoke.resolve(ret)
            },
            onError = { err ->
                invoke.reject("Compression failed: ${err.message ?: err::class.java.simpleName}")
            },
        )
    }

    @Command
    fun cancelCompression(invoke: Invoke) {
        val args = invoke.parseArgs(CancelCompressionArgs::class.java)
        val cancelled = transcoder.cancelCompression(args.jobId)
        val ret = JSObject().apply {
            put("jobId", args.jobId)
            put("cancelled", cancelled)
        }
        invoke.resolve(ret)
    }

    @Command
    fun installVerifiedApk(invoke: Invoke) {
        val args = invoke.parseArgs(InstallVerifiedApkArgs::class.java)
        try {
            val apkFile = File(args.apkPath)
            if (!apkFile.exists() || !apkFile.isFile) {
                invoke.reject("APK file not found: ${args.apkPath}")
                return
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                !activity.packageManager.canRequestPackageInstalls()
            ) {
                val settingsIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${activity.packageName}"),
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                activity.startActivity(settingsIntent)
                invoke.resolve(
                    JSObject().apply {
                        put("launched", false)
                        put(
                            "message",
                            "Please allow VidSize to install unknown apps, then tap Install Update again.",
                        )
                    }
                )
                return
            }

            val authority = "${activity.packageName}.vidsize.fileprovider"
            val apkUri = FileProvider.getUriForFile(activity, authority, apkFile)
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            activity.startActivity(installIntent)

            invoke.resolve(
                JSObject().apply {
                    put("launched", true)
                    put("message", "Android package installer launched.")
                }
            )
        } catch (e: Exception) {
            invoke.reject("Failed to launch APK installer: ${e.message ?: e::class.java.simpleName}")
        }
    }
}
