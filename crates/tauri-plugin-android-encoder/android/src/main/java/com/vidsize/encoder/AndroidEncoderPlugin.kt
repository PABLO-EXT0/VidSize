package com.vidsize.encoder

import androidx.core.view.WindowInsetsCompat
import androidx.core.view.ViewCompat
import androidx.core.graphics.Insets
import android.view.View
import android.graphics.Color
import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.Settings
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.media3.common.util.UnstableApi
import app.tauri.PermissionState
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.util.concurrent.Executor
import java.util.concurrent.Executors

@InvokeArg
class ProbeVideoArgs {
    lateinit var path: String
}

@InvokeArg
class AudioClipArgs {
    lateinit var path: String
    var startSec: Double = 0.0
    var endSec: Double = 0.0
}

@InvokeArg
class ExtractFramesArgs {
    lateinit var path: String
    lateinit var atSec: DoubleArray
    var width: Int? = null
    var height: Int? = null
    var maxHeight: Int? = null
}

@InvokeArg
class CompressVideoArgs {
    lateinit var jobId: String
    lateinit var inputPath: String
    lateinit var outputPath: String
    lateinit var codec: String
    var videoBitrateBps: Long = 0
    var width: Int? = null
    var height: Int? = null
    var startSec: Double? = null
    var endSec: Double? = null
    lateinit var audio: String
    var hdr: String? = null
    var onProgress: Channel? = null
}

@InvokeArg
class CancelCompressionArgs {
    lateinit var jobId: String
}

@InvokeArg
class PublishVideoArgs {
    lateinit var path: String
    lateinit var displayName: String
}

@InvokeArg
class DiscardVideoArgs {
    lateinit var uri: String
}

@InvokeArg
class SendVideosArgs {
    lateinit var app: String
    lateinit var paths: Array<String>
}

@InvokeArg
class OpenVideoArgs {
    lateinit var uri: String
}

@InvokeArg
class KeepAwakeArgs {
    var on: Boolean = false
}

@InvokeArg
class InstallVerifiedApkArgs {
    lateinit var apkPath: String
}

@InvokeArg
class DeleteOriginalArgs {
    lateinit var uri: String
    var sizeBytes: Long = 0
}

private const val STORAGE = "storage"
private const val READ_VIDEOS = "readVideos"
private const val READ_STORAGE = "readStorage"

/** Commands arrive on the main thread, so anything slow is handed to [io]. */
@UnstableApi
@TauriPlugin(
    permissions = [
        Permission(strings = [Manifest.permission.WRITE_EXTERNAL_STORAGE], alias = STORAGE),
        Permission(strings = [Manifest.permission.READ_MEDIA_VIDEO], alias = READ_VIDEOS),
        Permission(strings = [Manifest.permission.READ_EXTERNAL_STORAGE], alias = READ_STORAGE),
    ],
)
class AndroidEncoderPlugin(private val activity: Activity) : Plugin(activity) {

    private val transcoder by lazy { Media3Transcoder(activity.applicationContext) }
    private val io = Executors.newFixedThreadPool(3)
    // Adding videos never waits behind pictures being made or a big file being saved.
    private val reader = Executors.newFixedThreadPool(2)

    private val shared = SharedVideos(activity.packageName)

    // The app fits between the phone's bars. Drawn under them, the page could be
    // dragged by the height of a bar, with a side bar showing.
    private fun fitScreen(webView: WebView) {
        webView.overScrollMode = View.OVER_SCROLL_NEVER
        webView.isVerticalScrollBarEnabled = false
        webView.isHorizontalScrollBarEnabled = false
        webView.settings.setSupportZoom(false)
        val content = activity.findViewById<View>(android.R.id.content)
        content.setBackgroundColor(Color.parseColor("#0b0d10"))
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val types = WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
            val edge = insets.getInsets(types)
            view.setPadding(edge.left, edge.top, edge.right, edge.bottom)
            // Zeroed, not consumed: the page must not leave room for the bars again.
            WindowInsetsCompat.Builder(insets).setInsets(types, Insets.NONE).build()
        }
        content.requestApplyInsets()
    }

    override fun load(webView: WebView) {
        activity.runOnUiThread { fitScreen(webView) }
        shared.take(activity.intent)
    }

    override fun onNewIntent(intent: Intent) {
        shared.take(intent)
    }

    @Command
    fun takeShared(invoke: Invoke) {
        val paths = JSArray()
        shared.drain().forEach { paths.put(it) }
        invoke.resolve(JSObject().apply { put("paths", paths) })
    }

    // The plugin outlives its first activity, so it follows whichever one is showing.
    private var screen: Activity = activity
    private var keepScreenOn = false

    override fun onResume(activity: AppCompatActivity) {
        screen = activity
        // A new activity of a running app gets no load or onNewIntent. Taking twice adds nothing.
        shared.take(activity.intent)
        transcoder.reopen()
        applyKeepScreenOn()
    }

    // Closing the app must not leave the hardware encoder running.
    override fun onDestroy(activity: AppCompatActivity) {
        if (!activity.isChangingConfigurations) closeEncoder()
    }

    private fun closeEncoder() {
        transcoder.close()
        activity.applicationContext.stopService(Intent(activity, CloseWatcher::class.java))
    }

    /** Swiping the app away does not always destroy the activity first, so a service listens too. */
    private fun watchForSwipeAway(busy: Boolean) {
        val context = activity.applicationContext
        val watcher = Intent(context, CloseWatcher::class.java)
        if (busy) {
            CloseWatcher.onSwipedAway = ::closeEncoder
            // Android refuses this while the app is in the background; onDestroy still covers closing.
            runCatching { context.startService(watcher) }
        } else {
            context.stopService(watcher)
        }
    }

    private fun applyKeepScreenOn() {
        if (keepScreenOn) {
            screen.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            screen.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private fun inBackground(invoke: Invoke, on: Executor = io, work: () -> JSObject) {
        on.execute {
            try {
                invoke.resolve(work())
            } catch (e: VideoException) {
                invoke.reject(e.message)
            } catch (e: Exception) {
                invoke.reject("The phone could not do that: ${e.message ?: e.javaClass.simpleName}")
            } catch (e: OutOfMemoryError) {
                invoke.reject("The phone ran out of memory on this one.")
            }
        }
    }

    @Command
    fun getSupportedEncoders(invoke: Invoke) = inBackground(invoke) {
        val list = JSArray()
        for (encoder in transcoder.supportedEncoders()) {
            list.put(JSObject().apply {
                put("mimeType", encoder.mimeType)
                put("isHardware", encoder.isHardware)
            })
        }
        JSObject().apply {
            put("encoders", list)
            put("canTonemap", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
        }
    }

    @Command
    fun probeVideo(invoke: Invoke) {
        val args = invoke.parseArgs(ProbeVideoArgs::class.java)
        inBackground(invoke, reader) {
            val info = transcoder.probe(args.path)
            JSObject().apply {
                put("fileName", info.fileName)
                put("width", info.width)
                put("height", info.height)
                put("durationSec", info.durationSec)
                put("sizeBytes", info.sizeBytes)
                put("bitrateBps", info.bitrateBps)
                put("fps", info.fps)
                put("videoCodec", info.videoCodec)
                put("is10bit", info.is10Bit)
                put("isHdr", info.isHdr)
                put("videoStream", info.videoStream)
                put("hasAudio", info.hasAudio)
                info.audioCodec?.let { put("audioCodec", it) }
                info.audioBitrateBps?.let { put("audioBitrateBps", it) }
                put("audioChannels", info.audioChannels)
                put("audioTracks", info.audioTracks)
                put("subtitleTracks", info.subtitleTracks)
            }
        }
    }

    @Command
    fun audioClip(invoke: Invoke) {
        val args = invoke.parseArgs(AudioClipArgs::class.java)
        inBackground(invoke) {
            val data = transcoder.audioClip(args.path, args.startSec, args.endSec)
            JSObject().apply { data?.let { put("data", it) } }
        }
    }

    @Command
    fun extractFrames(invoke: Invoke) {
        val args = invoke.parseArgs(ExtractFramesArgs::class.java)
        inBackground(invoke) {
            val frames = JSArray()
            transcoder.frames(args.path, args.atSec, args.width, args.maxHeight, args.height).forEach { frames.put(it) }
            JSObject().apply { put("frames", frames) }
        }
    }

    @Command
    fun compressVideo(invoke: Invoke) {
        val args = invoke.parseArgs(CompressVideoArgs::class.java)
        val params = CompressParams(
            jobId = args.jobId,
            inputPath = args.inputPath,
            outputPath = args.outputPath,
            codec = args.codec,
            videoBitrateBps = args.videoBitrateBps,
            width = args.width,
            height = args.height,
            startSec = args.startSec,
            endSec = args.endSec,
            audio = args.audio,
            hdr = args.hdr,
        )
        transcoder.compress(
            params,
            onProgress = { done -> args.onProgress?.send(JSObject().apply { put("progress", done) }) },
            onDone = { result ->
                result.fold(
                    onSuccess = {
                        invoke.resolve(JSObject().apply {
                            put("sizeBytes", it.sizeBytes)
                            put("videoCodec", it.videoCodec)
                        })
                    },
                    onFailure = { invoke.reject(it.message) },
                )
            },
        )
    }

    @Command
    fun cancelCompression(invoke: Invoke) {
        transcoder.cancel(invoke.parseArgs(CancelCompressionArgs::class.java).jobId)
        invoke.resolve(JSObject())
    }

    @Command
    fun publishVideo(invoke: Invoke) {
        val needsPermission = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q &&
            ContextCompat.checkSelfPermission(activity, Manifest.permission.WRITE_EXTERNAL_STORAGE) !=
            PackageManager.PERMISSION_GRANTED
        if (needsPermission) {
            requestPermissionForAlias(STORAGE, invoke, "storagePermissionCallback")
        } else {
            publish(invoke)
        }
    }

    @PermissionCallback
    private fun storagePermissionCallback(invoke: Invoke) {
        if (getPermissionState(STORAGE) == PermissionState.GRANTED) {
            publish(invoke)
        } else {
            invoke.reject("VidSize needs permission to save videos. Allow it in your phone's settings.")
        }
    }

    private fun publish(invoke: Invoke) {
        val args = invoke.parseArgs(PublishVideoArgs::class.java)
        inBackground(invoke) {
            val saved = transcoder.publish(File(args.path), args.displayName)
            JSObject().apply {
                put("uri", saved.uri)
                put("sizeBytes", saved.sizeBytes)
            }
        }
    }

    @Command
    fun discardVideo(invoke: Invoke) {
        val args = invoke.parseArgs(DiscardVideoArgs::class.java)
        inBackground(invoke) {
            transcoder.discard(args.uri)
            JSObject()
        }
    }

    /** Deletes a video the person added, once Android has asked them too. */
    @Command
    fun deleteOriginal(invoke: Invoke) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            invoke.reject("This Android version does not let VidSize delete it. Delete it in your gallery.")
        } else if (getPermissionState(readAlias()) == PermissionState.GRANTED) {
            askToDelete(invoke)
        } else {
            requestPermissionForAlias(readAlias(), invoke, "readPermissionCallback")
        }
    }

    private fun readAlias() =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) READ_VIDEOS else READ_STORAGE

    // Looked for even after a "no": "only selected videos" counts as one, and may include this video.
    @PermissionCallback
    private fun readPermissionCallback(invoke: Invoke) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) askToDelete(invoke)
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
    private fun askToDelete(invoke: Invoke) {
        val args = invoke.parseArgs(DeleteOriginalArgs::class.java)
        io.execute {
            try {
                val item = LibraryVideo.find(activity.contentResolver, Uri.parse(args.uri), args.sizeBytes)
                val request = MediaStore.createDeleteRequest(activity.contentResolver, listOf(item))
                screen.runOnUiThread {
                    startIntentSenderForResult(
                        invoke,
                        IntentSenderRequest.Builder(request.intentSender).build(),
                        "deleteResult",
                    )
                }
            } catch (e: VideoException) {
                invoke.reject(e.message)
            } catch (e: Exception) {
                invoke.reject("The original could not be deleted: ${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    @ActivityCallback
    private fun deleteResult(invoke: Invoke, result: ActivityResult) {
        invoke.resolve(JSObject().apply { put("deleted", result.resultCode == Activity.RESULT_OK) })
    }

    @Command
    fun sendVideos(invoke: Invoke) {
        val args = invoke.parseArgs(SendVideosArgs::class.java)
        inBackground(invoke, reader) {
            val result = Handoff.send(screen, args.app, args.paths.toList())
            JSObject().apply {
                put("installed", result.installed)
                put("sent", result.sent)
                put("gone", result.gone)
            }
        }
    }

    @Command
    fun openOrbit(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("opened", Handoff.openOrbit(screen)) })
    }

    @Command
    fun openVideo(invoke: Invoke) {
        val uri = Uri.parse(invoke.parseArgs(OpenVideoArgs::class.java).uri)
        try {
            activity.contentResolver.openFileDescriptor(uri, "r")!!.close()
        } catch (e: Exception) {
            invoke.reject("The file is no longer there. It may have been moved or deleted.")
            return
        }
        try {
            screen.startActivity(Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "video/mp4")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
            invoke.resolve(JSObject())
        } catch (e: Exception) {
            invoke.reject("No app on this phone could play the video.")
        }
    }

    @Command
    fun keepAwake(invoke: Invoke) {
        keepScreenOn = invoke.parseArgs(KeepAwakeArgs::class.java).on
        screen.runOnUiThread {
            applyKeepScreenOn()
            watchForSwipeAway(keepScreenOn)
        }
        invoke.resolve(JSObject())
    }

    @Command
    fun installVerifiedApk(invoke: Invoke) {
        val args = invoke.parseArgs(InstallVerifiedApkArgs::class.java)
        fun answer(launched: Boolean, message: String) = invoke.resolve(JSObject().apply {
            put("launched", launched)
            put("message", message)
        })
        try {
            val apk = File(args.apkPath)
            if (!apk.isFile) {
                invoke.reject("The downloaded update is missing. Try again.")
                return
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
                screen.startActivity(
                    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")),
                )
                answer(false, "Please allow VidSize to install unknown apps, then tap Install Update again.")
                return
            }
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.vidsize.fileprovider", apk)
            screen.startActivity(Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
            answer(true, "Android package installer launched.")
        } catch (e: Exception) {
            invoke.reject("The installer did not open: ${e.message ?: e.javaClass.simpleName}")
        }
    }
}
