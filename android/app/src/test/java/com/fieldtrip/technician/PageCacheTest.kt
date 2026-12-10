package com.fieldtrip.technician

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class PageCacheTest {
    private val installation = "https://app.example/x1/token"
    private fun page(value: String = "app") = CachedPage(installation,
        "<!doctype html><html><script>window.__fieldTripWrapperVersion = 1;</script>$value</html>".toByteArray(),
        mapOf("Content-Type" to "text/html; charset=utf-8", "Content-Security-Policy" to "default-src 'none'; script-src 'unsafe-inline'", "X-Content-Type-Options" to "nosniff", "Referrer-Policy" to "no-referrer"))
    @Test fun cachedShellIsReturnedWhileNetworkRevalidationIsStillHeld() {
        val directory = Files.createTempDirectory("fieldtrip-page").toFile()
        val executor = Executors.newSingleThreadExecutor()
        val release = CountDownLatch(1)
        val started = CountDownLatch(1)
        val updated = CountDownLatch(1)
        try {
            val cache = PageCache(File(directory, "page"), installation)
            cache.save(page("saved"))
            val result = cache.load(executor, { started.countDown(); release.await(); page("fresh") }) { updated.countDown() }
            assertTrue(String(result!!.bytes).contains("saved"))
            assertEquals("nosniff", result.headers["X-Content-Type-Options"])
            assertTrue(started.await(2, TimeUnit.SECONDS))
            assertEquals(1L, updated.count)
            release.countDown()
            assertTrue(updated.await(2, TimeUnit.SECONDS))
            assertTrue(String(cache.read()!!.bytes).contains("fresh"))
        } finally { release.countDown(); executor.shutdownNow(); directory.deleteRecursively() }
    }
    @Test fun anotherInstallationCannotLoadSavedHtmlOrItsHeaders() {
        val directory = Files.createTempDirectory("fieldtrip-page").toFile()
        try {
            val file = File(directory, "page")
            PageCache(file, installation).save(page())
            assertNull(PageCache(file, "https://app.example/x1/other").read())
            assertNotNull(PageCache(file, installation).read())
        } finally { directory.deleteRecursively() }
    }
    @Test fun missingSecurityHeadersCorruptHtmlAndLegacyRawCachesAreRefused() {
        val directory = Files.createTempDirectory("fieldtrip-page").toFile()
        try {
            val file = File(directory, "page")
            val cache = PageCache(file, installation)
            for (bad in listOf(page().copy(headers = emptyMap()), page().copy(bytes = "<html>login</html>".toByteArray()), page().copy(bytes = ByteArray(3000001)))) {
                assertFalse(cache.save(bad))
                assertNull(cache.read())
            }
            cache.save(page())
            val bytes = file.readBytes(); bytes[bytes.lastIndex] = (bytes.last().toInt() xor 1).toByte(); file.writeBytes(bytes)
            assertNull(cache.read())
            file.writeText("<!doctype html>legacy raw shell")
            assertNull(cache.read())
        } finally { directory.deleteRecursively() }
    }
    @Test fun securityHeaderUpdatesAreSavedWithoutReplacingTheRunningShell() {
        val directory = Files.createTempDirectory("fieldtrip-page").toFile()
        val executor = Executors.newSingleThreadExecutor()
        val updated = CountDownLatch(1)
        try {
            val cache = PageCache(File(directory, "page"), installation)
            cache.save(page())
            val changed = page().copy(headers = page().headers + ("Content-Security-Policy" to "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'"))
            val running = cache.load(executor, { changed }) { updated.countDown() }
            assertTrue(updated.await(2, TimeUnit.SECONDS))
            assertEquals("default-src 'none'; script-src 'unsafe-inline'", running!!.headers["Content-Security-Policy"])
            assertTrue(cache.read()!!.headers["Content-Security-Policy"]!!.contains("base-uri"))
        } finally { executor.shutdownNow(); directory.deleteRecursively() }
    }
    @Test fun failedOrUnchangedRevalidationLeavesExistingShellWithoutAnUpdate() {
        val directory = Files.createTempDirectory("fieldtrip-page").toFile()
        val executor = Executors.newSingleThreadExecutor()
        val completed = CountDownLatch(2)
        var signals = 0
        try {
            val cache = PageCache(File(directory, "page"), installation)
            cache.save(page())
            cache.load(executor, { completed.countDown(); error("offline") }) { signals++ }
            executor.submit { }.get(2, TimeUnit.SECONDS)
            cache.load(executor, { completed.countDown(); page() }) { signals++ }
            executor.submit { }.get(2, TimeUnit.SECONDS)
            assertTrue(completed.await(1, TimeUnit.SECONDS))
            assertNotNull(cache.read())
            assertEquals(0, signals)
        } finally { executor.shutdownNow(); directory.deleteRecursively() }
    }
    @Test fun lowercaseHttp2HeadersPassValidationAndColdOfflineLeavesNoTempFiles() {
        val directory = Files.createTempDirectory("fieldtrip-page").toFile()
        val executor = Executors.newSingleThreadExecutor()
        try {
            val file = File(directory, "page")
            val cache = PageCache(file, installation)
            assertNull(cache.load(executor, { error("offline") }) { })
            assertEquals(emptyList<String>(), directory.listFiles()?.map { it.name } ?: emptyList<String>())
            val http2Headers = mapOf(
                "content-type" to "text/html; charset=utf-8",
                "content-security-policy" to "default-src 'none'; script-src 'unsafe-inline'",
                "x-content-type-options" to "nosniff",
                "referrer-policy" to "no-referrer"
            )
            assertTrue(cache.save(page().copy(headers = http2Headers)))
            assertNotNull(cache.read())
            assertFalse(cache.save(page().copy(headers = http2Headers - "x-content-type-options")))
            assertFalse(cache.save(page().copy(bytes = "<!doctype html><html><body>no wrapper</body></html>".toByteArray())))
        } finally { executor.shutdownNow(); directory.deleteRecursively() }
    }
}
