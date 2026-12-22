package com.vidsize.encoder

import android.content.ContentResolver
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.annotation.RequiresApi
import java.io.FileInputStream
import java.nio.ByteBuffer

/**
 * The picker hands over an address that can only be read. Deleting needs the
 * library's own entry for the same video, found here by size and content.
 */
internal object LibraryVideo {
    private const val SAMPLE = 256 * 1024
    private const val GONE = "The original is no longer there. It may have been moved or deleted."

    @RequiresApi(Build.VERSION_CODES.R)
    fun find(resolver: ContentResolver, picked: Uri, sizeBytes: Long): Uri {
        val size = runCatching {
            resolver.query(picked, arrayOf(OpenableColumns.SIZE), null, null, null)?.use {
                if (it.moveToFirst()) it.getLong(0) else null
            }
        }.getOrNull() ?: throw VideoException(GONE)
        if (size != sizeBytes) throw VideoException("The original has changed since it was pressed, so it was kept.")
        val wanted = samples(resolver, picked, size) ?: throw VideoException(GONE)

        val same = mutableListOf<Pair<Long, Uri>>()
        resolver.query(
            MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL),
            arrayOf(MediaStore.Video.Media._ID, MediaStore.Video.Media.VOLUME_NAME),
            "${MediaStore.Video.Media.SIZE} = ?",
            arrayOf(size.toString()),
            null,
        )?.use {
            while (it.moveToNext()) {
                val id = it.getLong(0)
                val item = MediaStore.Video.Media.getContentUri(it.getString(1), id)
                if (samples(resolver, item, size)?.contentEquals(wanted) == true) same.add(id to item)
            }
        }
        if (same.isEmpty()) {
            throw VideoException(
                "VidSize could not find the original in your video library. " +
                    "Allow it to see all videos in your phone's settings, or delete it in your gallery.",
            )
        }
        // Picker and library addresses usually end in the same number, which settles identical twins.
        val number = picked.lastPathSegment?.substringAfterLast(':')?.toLongOrNull()
        return same.firstOrNull { it.first == number }?.second
            ?: same.singleOrNull()?.second
            ?: throw VideoException("There are identical copies of this video. Delete the one you mean in your gallery.")
    }

    /**
     * Pieces from the middle. The start and end can hold the place a video was
     * taken, which Android blanks out for some readers and not others.
     */
    private fun samples(resolver: ContentResolver, uri: Uri, size: Long): ByteArray? = runCatching {
        resolver.openFileDescriptor(uri, "r")?.use { file ->
            FileInputStream(file.fileDescriptor).channel.use { channel ->
                val piece = minOf(SAMPLE.toLong(), size / 4).toInt()
                val out = ByteBuffer.allocate(piece * 3)
                for (quarter in 1..3) {
                    out.limit(piece * quarter)
                    var at = size / 4 * quarter - piece / 2
                    while (out.hasRemaining()) {
                        val read = channel.read(out, at)
                        if (read < 0) break
                        at += read
                    }
                }
                out.array()
            }
        }
    }.getOrNull()
}
