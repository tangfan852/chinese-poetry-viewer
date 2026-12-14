package io.github.tangfan852.poetry

import android.content.Context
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

    class InsufficientSpaceException(val availableBytes: Long, val requiredBytes: Long) :
        IOException("Insufficient storage: available=${availableBytes / (1024 * 1024)}MB, required=${requiredBytes / (1024 * 1024)}MB")

    fun isInstalled(context: Context): Boolean {
        return try {
            val manifest = readManifest(context)
            val version = manifest.optInt("version", 1)
            val totalBytes = manifest.getLong("totalBytes")
            val dbFile = context.getDatabasePath("poetry_v${version}.db")
            val readyFile = File(dbFile.parentFile ?: context.filesDir, "poetry_v${version}.ready")
            dbFile.exists() &&
                dbFile.length() == totalBytes &&
                readyFile.exists() &&
                readyFile.readText(Charsets.UTF_8).trim() == totalBytes.toString()
        } catch (_: Exception) {
            false
        }
    }

    fun clearInstalled(context: Context) {
        try {
            val probe = context.getDatabasePath("poetry_v1.db")
            val parentDir = probe.parentFile ?: return
            parentDir.listFiles()?.forEach { f ->
                if (f.name.startsWith("poetry_v")) {
                    f.delete()
                }
            }
        } catch (_: Exception) {
        }
    }

    fun ensureInstalled(
        context: Context,
        onProgress: (writtenBytes: Long, totalBytes: Long) -> Unit
    ): File {
        val manifest = readManifest(context)
        val version = manifest.optInt("version", 1)
        val totalBytes = manifest.getLong("totalBytes")
        val partsJson = manifest.getJSONArray("parts")
        val parts = ArrayList<String>(partsJson.length())
        for (i in 0 until partsJson.length()) {
            parts.add(partsJson.getString(i))
        }

        val dbFile = context.getDatabasePath("poetry_v${version}.db")
        val parentDir = dbFile.parentFile ?: context.filesDir
        if (!parentDir.exists() && !parentDir.mkdirs()) {
            throw IOException("Failed to create database directory: ${parentDir.absolutePath}")
        }
        val readyFile = File(parentDir, "poetry_v${version}.ready")

        if (dbFile.exists() &&
            dbFile.length() == totalBytes &&
            readyFile.exists() &&
            readyFile.readText(Charsets.UTF_8).trim() == totalBytes.toString()
        ) {
            onProgress(totalBytes, totalBytes)
            return dbFile
        }

        // Remove stale temp, WAL/SHM sidecars, ready markers, or older database versions first
        parentDir.listFiles()?.forEach { f ->
            if (f.name.startsWith("poetry_v")) {
                f.delete()
            }
        }

        // Verify actual available storage before starting extraction (+32 MB safety margin)
        val requiredBytes = totalBytes + 32L * 1024L * 1024L
        val availableBytes = try {
            StatFs(parentDir.absolutePath).availableBytes
        } catch (_: Exception) {
            Long.MAX_VALUE
        }
        if (availableBytes < requiredBytes) {
            throw InsufficientSpaceException(availableBytes, requiredBytes)
        }

        val tmpFile = File(parentDir, "${dbFile.name}.tmp")
        if (tmpFile.exists()) {
            tmpFile.delete()
        }

        val partEnum = object : Enumeration<InputStream> {
            private var index = 0
            override fun hasMoreElements(): Boolean = index < parts.size
            override fun nextElement(): InputStream {
                val assetPath = "db/${parts[index]}"
                index += 1
                return context.assets.open(assetPath)
            }
        }

        var written = 0L
        var lastReportedPercent = -1

        // Write directly to FileOutputStream with a 256 KB buffer so fos remains open during fd.sync()
        SequenceInputStream(partEnum).use { seqIn ->
            GZIPInputStream(seqIn, 65536).use { gzipIn ->
                FileOutputStream(tmpFile).use { fos ->
                    val buffer = ByteArray(256 * 1024)
                    while (true) {
                        val read = gzipIn.read(buffer)
                        if (read <= 0) break
                        fos.write(buffer, 0, read)
                        written += read
                        if (totalBytes > 0) {
                            val pct = ((written * 100L) / totalBytes).toInt().coerceIn(0, 100)
                            if (pct != lastReportedPercent) {
                                lastReportedPercent = pct
                                onProgress(written, totalBytes)
                            }
                        }
                    }
                    fos.flush()
                    try {
                        fos.fd.sync()
                    } catch (_: SyncFailedException) {
                        // Some virtual/FUSE storage layers disallow explicit fsync; flush already completed
                    }
                }
            }
        }

        if (written != totalBytes) {
            tmpFile.delete()
            throw IOException("Database extraction size mismatch: expected $totalBytes, got $written")
        }

        if (dbFile.exists()) {
            dbFile.delete()
        }

        if (!tmpFile.renameTo(dbFile)) {
            copyFile(tmpFile, dbFile)
            tmpFile.delete()
        }

        readyFile.writeText(totalBytes.toString(), Charsets.UTF_8)
        onProgress(totalBytes, totalBytes)
        return dbFile
    }

    private fun readManifest(context: Context): JSONObject {
        val text = context.assets.open("db/manifest.json").bufferedReader(Charsets.UTF_8).use {
            it.readText()
        }
        return JSONObject(text)
    }

    private fun copyFile(src: File, dst: File) {
        FileInputStream(src).use { input ->
            FileOutputStream(dst).use { output ->
                val buf = ByteArray(256 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    output.write(buf, 0, n)
                }
                output.flush()
                try {
                    output.fd.sync()
                } catch (_: SyncFailedException) {
                    // Ignore fsync failure on virtual filesystems
                }
            }
        }
    }
}
