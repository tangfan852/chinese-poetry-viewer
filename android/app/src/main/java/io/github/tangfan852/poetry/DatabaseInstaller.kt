package io.github.tangfan852.poetry

import android.content.Context
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.SequenceInputStream
import java.util.Enumeration
import java.util.zip.GZIPInputStream

object DatabaseInstaller {

    fun isInstalled(context: Context): Boolean {
        return try {
            val manifest = readManifest(context)
            val version = manifest.optInt("version", 1)
            val totalBytes = manifest.getLong("totalBytes")
            val dbFile = context.getDatabasePath("poetry_v${version}.db")
            dbFile.exists() && dbFile.length() == totalBytes
        } catch (_: Exception) {
            false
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
        if (!parentDir.exists()) {
            parentDir.mkdirs()
        }

        if (dbFile.exists() && dbFile.length() == totalBytes) {
            onProgress(totalBytes, totalBytes)
            return dbFile
        }

        // Remove stale temp or older database versions to save user storage
        parentDir.listFiles()?.forEach { f ->
            if (f.name.startsWith("poetry_v") && f.name != dbFile.name) {
                f.delete()
            }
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

        SequenceInputStream(partEnum).use { seqIn ->
            GZIPInputStream(seqIn, 65536).use { gzipIn ->
                FileOutputStream(tmpFile).use { fos ->
                    BufferedOutputStream(fos, 65536).use { bos ->
                        val buffer = ByteArray(65536)
                        while (true) {
                            val read = gzipIn.read(buffer)
                            if (read <= 0) break
                            bos.write(buffer, 0, read)
                            written += read
                            if (totalBytes > 0) {
                                val pct = ((written * 100L) / totalBytes).toInt()
                                if (pct != lastReportedPercent) {
                                    lastReportedPercent = pct
                                    onProgress(written, totalBytes)
                                }
                            }
                        }
                        bos.flush()
                    }
                    fos.fd.sync()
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
                val buf = ByteArray(65536)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    output.write(buf, 0, n)
                }
                output.flush()
                output.fd.sync()
            }
        }
    }
}
