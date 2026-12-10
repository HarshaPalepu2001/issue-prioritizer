package com.fieldtrip.technician

import java.io.*
import java.security.MessageDigest
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean

/** A public shell only: exact installation URL, HTML and security headers are
 * persisted together. No API result, cookie or bearer enters this cache. */
data class CachedPage(val installation: String, val bytes: ByteArray, val headers: Map<String, String>) {
    fun valid(expectedInstallation: String): Boolean {
        if (installation != expectedInstallation || bytes.isEmpty() || bytes.size > 3000000) return false
        val names = headers.mapKeys { it.key.lowercase() }
        if (!names["content-type"].orEmpty().startsWith("text/html", true) || names["content-security-policy"].isNullOrBlank() ||
            names["x-content-type-options"] != "nosniff" || names["referrer-policy"] != "no-referrer") return false
        val html = String(bytes, Charsets.UTF_8)
        return html.trimStart().startsWith("<!doctype html>", true) && Regex("window\\.__fieldTripWrapperVersion\\s*=\\s*1\\s*;").containsMatchIn(html) && html.trimEnd().endsWith("</html>", true)
    }
}
class PageCache(private val file: File, private val installation: String) {
    private val revalidating = AtomicBoolean(false)
    private fun digest(page: CachedPage): ByteArray = MessageDigest.getInstance("SHA-256").digest(ByteArrayOutputStream().also { bytes ->
        DataOutputStream(bytes).use { output ->
            output.writeUTF(page.installation)
            page.headers.toSortedMap().forEach { (name, value) -> output.writeUTF(name); output.writeUTF(value) }
            output.write(page.bytes)
        }
    }.toByteArray())
    @Synchronized fun read(): CachedPage? = runCatching {
        DataInputStream(BufferedInputStream(FileInputStream(file))).use { input ->
            require(input.readInt() == 0x46545031)
            val url = input.readUTF()
            val count = input.readInt(); require(count in 1..32)
            val headers = (1..count).associate { input.readUTF() to input.readUTF() }
            val size = input.readInt(); require(size in 1..3000000)
            val bytes = ByteArray(size).also { input.readFully(it) }
            val hash = ByteArray(32).also { input.readFully(it) }
            val page = CachedPage(url, bytes, headers)
            require(input.read() == -1 && page.valid(installation) && MessageDigest.isEqual(hash, digest(page)))
            page
        }
    }.getOrNull()
    @Synchronized fun save(page: CachedPage): Boolean {
        if (!page.valid(installation)) return false
        val temporary = File(file.path + ".next")
        return runCatching {
            FileOutputStream(temporary).use { stream ->
                val output = DataOutputStream(BufferedOutputStream(stream))
                output.writeInt(0x46545031); output.writeUTF(page.installation); output.writeInt(page.headers.size)
                page.headers.forEach { (key, value) -> output.writeUTF(key); output.writeUTF(value) }
                output.writeInt(page.bytes.size); output.write(page.bytes); output.write(digest(page)); output.flush(); stream.fd.sync()
            }
            check(temporary.renameTo(file)); true
        }.getOrElse { temporary.delete(); false }
    }
    fun load(executor: Executor, fetch: () -> CachedPage, onUpdate: () -> Unit): CachedPage? {
        val cached = read()
        if (cached == null) return runCatching { fetch().takeIf { it.valid(installation) }?.also { save(it) } }.getOrNull()
        if (revalidating.compareAndSet(false, true)) {
            try {
                executor.execute {
                    try {
                        val fresh = fetch()
                        if (fresh.valid(installation) && !MessageDigest.isEqual(digest(cached), digest(fresh)) && save(fresh)) onUpdate()
                    } catch (_: Exception) { /* Saved shell remains usable offline. */ }
                    finally { revalidating.set(false) }
                }
            } catch (_: java.util.concurrent.RejectedExecutionException) { revalidating.set(false) }
        }
        return cached
    }
}
