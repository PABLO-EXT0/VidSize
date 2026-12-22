package com.vidsize.encoder

import android.app.Service
import android.content.Intent
import android.os.IBinder

/** Runs only while videos are being pressed, to hear when the app is swiped away. */
class CloseWatcher : Service() {
    companion object {
        var onSwipedAway: (() -> Unit)? = null
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_NOT_STICKY

    override fun onTaskRemoved(rootIntent: Intent?) {
        onSwipedAway?.invoke()
        stopSelf()
    }
}
