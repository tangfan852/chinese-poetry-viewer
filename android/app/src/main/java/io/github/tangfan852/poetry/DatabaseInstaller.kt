package io.github.tangfan852.poetry

import android.content.Context
import android.content.res.AssetManager
import android.os.StatFs
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.SequenceInputStream
import java.io.SyncFailedException
import java.util.Enumeration
import java.util.zip.GZIPInputStream

object DatabaseInstaller {

    private data class ManifestInfo(val version: Int, val totalBytes: Long, val parts: List<String>)

    @Volatile
    private var cachedManifest: ManifestInfo? = null

    class InsufficientSpaceException(val availableBytes: Long, val requiredBytes: Long) :
        IOException("Insufficient storage: available=${availableBytes / (1024 * 1024)}MB, required=${requiredBytes / (1024 * 1024)}MB")

    private fun getManifest(context: Context): ManifestInfo {
        cachedManifest?.let { return it }
        val text = context.assets.open("db/manifest.json").bufferedReader(Charsets.UTF_8).use { it.readText() }
        val obj = JSONObject(text)
        val partsJson = obj.getJSONArray("parts")
        val parts = List(partsJson.length()) { i -> partsJson.getString(i) }
        return ManifestInfo(
            version = obj.optInt("version", 1),
            totalBytes = obj.getLong("totalBytes"),
            parts = parts
        ).also { cachedManifest = it }
    }

    /** Fast O(1) stat check (<0.15ms) for normal launches after first install. */
    fun getInstalledDbOrNull(context: Context): File? {
        return try {
            val info = getManifest(context)
            val dbFile = context.getDatabasePath("poetry_v${info.version}.db")
            val readyFile = File(dbFile.parentFile ?: context.filesDir, "poetry_v${info.version}.ready")
            if (readyFile.exists() && dbFile.length() == info.totalBytes) dbFile else null
        } catch (_: Exception) {
            null
        }
    }

    fun clearInstalled(context: Context) {
        try {
            val parentDir = context.getDatabasePath("poetry_v1.db").parentFile ?: return
            parentDir.listFiles()?.forEach { f ->
                if (f.name.startsWith("poetry_v")) f.delete()
            }
        } catch (_: Exception) {
        }
    }

    fun ensureInstalled(
        context: Context,
        onProgress: (writtenBytes: Long, totalBytes: Long) -> Unit
    ): File {
        getInstalledDbOrNull(context)?.let { existing ->
            val total = getManifest(context).totalBytes
            onProgress(total, total)
            return existing
        }

        val info = getManifest(context)
        val dbFile = context.getDatabasePath("poetry_v${info.version}.db")
        val parentDir = dbFile.parentFile ?: context.filesDir
        if (!parentDir.exists() && !parentDir.mkdirs()) {
            throw IOException("Failed to create database directory: ${parentDir.absolutePath}")
        }
        val readyFile = File(parentDir, "poetry_v${info.version}.ready")

        parentDir.listFiles()?.forEach { f ->
            if (f.name.startsWith("poetry_v")) f.delete()
        }

        val requiredBytes = info.totalBytes + 32L * 1024L * 1024L
        val availableBytes = try {
            StatFs(parentDir.absolutePath).availableBytes
        } catch (_: Exception) {
            Long.MAX_VALUE
        }
        if (availableBytes < requiredBytes) {
            throw InsufficientSpaceException(availableBytes, requiredBytes)
        }

        val tmpFile = File(parentDir, "${dbFile.name}.tmp")
        val partEnum = object : Enumeration<InputStream> {
            private var index = 0
            override fun hasMoreElements(): Boolean = index < info.parts.size
            override fun nextElement(): InputStream {
                val path = "db/${info.parts[index++]}"
                return context.assets.open(path, AssetManager.ACCESS_STREAMING)
            }
        }

        var written = 0L
        var lastPct = -1

        SequenceInputStream(partEnum).use { seqIn ->
            GZIPInputStream(seqIn, 131072).use { gzipIn ->
                FileOutputStream(tmpFile).use { fos ->
                    val buffer = ByteArray(512 * 1024)
                    while (true) {
                        val read = gzipIn.read(buffer)
                        if (read <= 0) break
                        fos.write(buffer, 0, read)
                        written += read
                        if (info.totalBytes > 0) {
                            val pct = ((written * 100L) / info.totalBytes).toInt().coerceIn(0, 100)
                            if (pct != lastPct) {
                                lastPct = pct
                                onProgress(written, info.totalBytes)
                            }
                        }
                    }
                    fos.flush()
                    try {
                        fos.fd.sync()
                    } catch (_: SyncFailedException) {
                    }
                }
            }
        }

        if (written != info.totalBytes) {
            tmpFile.delete()
            throw IOException("Database extraction size mismatch: expected ${info.totalBytes}, got $written")
        }

        if (dbFile.exists()) dbFile.delete()
        if (!tmpFile.renameTo(dbFile)) {
            copyFile(tmpFile, dbFile)
            tmpFile.delete()
        }

        readyFile.writeText(info.totalBytes.toString(), Charsets.UTF_8)
        onProgress(info.totalBytes, info.totalBytes)
        return dbFile
    }

    private fun copyFile(src: File, dst: File) {
        FileInputStream(src).use { input ->
            FileOutputStream(dst).use { output ->
                val buf = ByteArray(512 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    output.write(buf, 0, n)
                }
                output.flush()
                try {
                    output.fd.sync()
                } catch (_: SyncFailedException) {
                }
            }
        }
    }
}
