package com.vidsize.encoder

import android.content.Intent
import android.net.Uri
import android.os.Build

/** Videos another app sent here, held until the interface asks for them. */
internal class SharedVideos(private val ownPackage: String) {
    private val waiting = LinkedHashSet<String>()

    @Synchronized
    fun take(intent: Intent?) {
        if (intent == null) return
        if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return
        // Reopened from the recent apps list, Android hands over the old send again.
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        // Only addresses another app lets us read: a file path or our own provider could point at VidSize's private files.
        for (uri in streams(intent)) {
            val owner = uri.authority?.substringAfterLast('@') ?: continue
            if (uri.scheme == "content" && owner != ownPackage && !owner.startsWith("$ownPackage.")) waiting.add(uri.toString())
        }
        intent.removeExtra(Intent.EXTRA_STREAM)
    }

    @Synchronized
    fun drain(): List<String> = waiting.toList().also { waiting.clear() }

    @Suppress("DEPRECATION")
    private fun streams(intent: Intent): List<Uri> = runCatching {
        val many = intent.action == Intent.ACTION_SEND_MULTIPLE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (many) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)?.filterNotNull()
            else listOfNotNull(intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java))
        } else {
            if (many) intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.filterNotNull()
            else listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
        }
    }.getOrNull().orEmpty()
}
