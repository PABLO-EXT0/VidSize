package com.vidsize.encoder

import androidx.core.content.FileProvider

/**
 * Dedicated FileProvider subclass so the plugin's authority and file_paths
 * do not collide with the host app's default androidx.core.content.FileProvider
 * during Android manifest merging.
 */
class VidSizeFileProvider : FileProvider()
