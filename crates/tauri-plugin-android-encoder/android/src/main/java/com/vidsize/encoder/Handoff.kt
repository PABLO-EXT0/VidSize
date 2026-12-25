package com.vidsize.encoder

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri

/** Hands videos to PABLO's other apps, or opens the place to get one. */
internal object Handoff {
    private const val ORBIT = "space.vortexmc.orbit"
    private const val SLEEVE = "space.vortexmc.sleeve"

    /** Only Sleeve 0.12 and later answer this, so an older one never saves a video unlocked. */
    private const val LOCK = "$SLEEVE.action.ADD_LOCKED"

    class Result(val installed: Boolean, val sent: Int, val gone: Int)

    fun send(activity: Activity, app: String, paths: List<String>): Result {
        val readable = paths.map(Uri::parse).filter { uri ->
            uri.scheme == "content" && runCatching { activity.contentResolver.openFileDescriptor(uri, "r")!!.close() }.isSuccess
        }
        val gone = paths.size - readable.size
        if (readable.isEmpty()) return Result(true, 0, gone)
        val locked = app == "locked"
        // Sleeve takes a list into Locked even for one video.
        val many = locked || readable.size > 1
        val intent = Intent(
            when {
                locked -> LOCK
                many -> Intent.ACTION_SEND_MULTIPLE
                else -> Intent.ACTION_SEND
            },
        ).apply {
            setPackage(if (app == "boxcar") "com.boxcar.app" else SLEEVE)
            type = "video/*"
            if (many) putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(readable))
            else putExtra(Intent.EXTRA_STREAM, readable[0])
            // The clip is what carries the permission to read to every one of them.
            clipData = ClipData.newRawUri(null, readable[0]).also { clip ->
                readable.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
            }
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        if (intent.resolveActivity(activity.packageManager) == null) return Result(false, 0, gone)
        activity.startActivity(intent)
        return Result(true, readable.size, gone)
    }

    /** Orbit installs PABLO's apps. False when it is not here either. */
    fun openOrbit(activity: Activity): Boolean {
        val orbit = activity.packageManager.getLaunchIntentForPackage(ORBIT) ?: return false
        activity.startActivity(orbit)
        return true
    }
}
