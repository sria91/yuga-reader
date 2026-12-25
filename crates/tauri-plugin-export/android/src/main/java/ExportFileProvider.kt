package dev.yuga.export

import androidx.core.content.FileProvider

/**
 * The plugin's own FileProvider. A subclass, so the manifest merger keeps it
 * apart from the app's FileProvider, which has other paths and authority.
 */
class ExportFileProvider : FileProvider()
