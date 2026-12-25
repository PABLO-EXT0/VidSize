package com.vidsize.encoder

import android.graphics.Bitmap
import android.graphics.Color

internal object Pictures {
    /** Nothing in it is brighter than a very dark grey. */
    fun isBlack(picture: Bitmap): Boolean {
        val small = Bitmap.createScaledBitmap(picture, 32, 32, true)
        // A small copy in a plain format, whatever the frame came in.
        val plain = small.copy(Bitmap.Config.ARGB_8888, false) ?: return false
        val pixels = IntArray(32 * 32)
        plain.getPixels(pixels, 0, 32, 0, 0, 32, 32)
        if (plain !== small) plain.recycle()
        if (small !== picture) small.recycle()
        return pixels.all { maxOf(Color.red(it), Color.green(it), Color.blue(it)) < 24 }
    }
}
