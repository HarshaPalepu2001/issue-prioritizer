package com.fieldtrip.technician

import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.TimeUnit

internal data class HttpResult(val status: Int, val bytes: ByteArray, val headers: Map<String, String>, val retryAfterSeconds: Long?)

/** One total deadline also bounds slow streams and output writes. Only safe
 * reads may retry once, within that same budget and a short Retry-After. */
class HttpTransport(private val deadlineMs: Long = 45000) {
    internal fun exchange(url: URL, method: String, headers: Map<String, String> = emptyMap(), body: ByteArray? = null): HttpResult {
        val deadline = System.nanoTime() + deadlineMs * 1000000
        val active = AtomicReference<HttpURLConnection>()
        val future = try { requests.submit<HttpResult> { exchangeBefore(url, method, headers, body, deadline, active) } }
        catch (_: java.util.concurrent.RejectedExecutionException) { throw ApiFailure(503, "Too many requests are waiting. Try again shortly.", "BUSY", true) }
        try { return future.get(deadlineMs, TimeUnit.MILLISECONDS) }
        catch (_: TimeoutException) {
            future.cancel(true)
            // Some platform disconnect implementations wait for a blocking read.
            // Cancellation must never extend the caller's total deadline.
            active.get()?.let { connection -> runCatching { cancellations.execute { connection.disconnect() } } }
            throw timeout()
        } catch (error: ExecutionException) { throw (error.cause as? Exception ?: error) }
        catch (error: InterruptedException) { future.cancel(true); Thread.currentThread().interrupt(); throw error }
    }
    private fun exchangeBefore(url: URL, method: String, headers: Map<String, String>, body: ByteArray?, deadline: Long, active: AtomicReference<HttpURLConnection>): HttpResult {
        var attempt = 0
        while (true) {
            val remaining = ((deadline - System.nanoTime()) / 1000000).coerceAtLeast(1)
            if (System.nanoTime() >= deadline) throw timeout()
            val connection = url.openConnection() as HttpURLConnection
            active.set(connection)
            val result = try {
                connection.instanceFollowRedirects = false; connection.requestMethod = method
                connection.connectTimeout = minOf(10000L, remaining).toInt(); connection.readTimeout = minOf(35000L, remaining).toInt()
                headers.forEach { (name, value) -> connection.setRequestProperty(name, value) }
                if (body != null) {
                    connection.doOutput = true; connection.setFixedLengthStreamingMode(body.size)
                    connection.outputStream.use { output ->
                        var offset = 0
                        while (offset < body.size) {
                            if (System.nanoTime() >= deadline || Thread.currentThread().isInterrupted) throw timeout()
                            val count = minOf(8192, body.size - offset); output.write(body, offset, count); offset += count
                        }
                    }
                }
                val status = connection.responseCode
                val responseHeaders = connection.headerFields.filterKeys { it != null }.mapValues { it.value.joinToString(",") }
                val bytes = (if (status in 200..299) connection.inputStream else connection.errorStream)?.use { input ->
                    readPage(input, checkDeadline = {
                        val left = (deadline - System.nanoTime()) / 1000000
                        if (left <= 0 || Thread.currentThread().isInterrupted) throw timeout()
                        connection.readTimeout = minOf(35000L, left).toInt().coerceAtLeast(1)
                    })
                } ?: ByteArray(0)
                if (System.nanoTime() >= deadline) throw timeout()
                HttpResult(status, bytes, responseHeaders, retryAfter(connection.getHeaderField("Retry-After")))
            } catch (error: IOException) {
                if (error is SocketTimeoutException || System.nanoTime() >= deadline) throw timeout()
                throw ApiFailure(503, "Could not connect. Check your connection and try again.", "NETWORK_UNAVAILABLE", true)
            } finally { connection.disconnect(); active.compareAndSet(connection, null) }
            val delay = result.retryAfterSeconds
            if (method == "GET" && attempt++ == 0 && result.status in setOf(429, 503) && delay != null && delay in 0..2 &&
                deadline - System.nanoTime() > (delay * 1000 + 1000) * 1000000) {
                if (delay > 0) Thread.sleep(delay * 1000)
                continue
            }
            return result
        }
    }
    private fun timeout() = ApiFailure(504, "The request timed out. Check its status before trying again.", "TIMEOUT", true)
    private fun retryAfter(value: String?): Long? = value?.trim()?.let { text ->
        text.toLongOrNull()?.coerceAtLeast(0) ?: runCatching {
            ((ZonedDateTime.parse(text, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli() - System.currentTimeMillis() + 999) / 1000).coerceAtLeast(0)
        }.getOrNull()
    }
    companion object {
        private val requests = NativeTasks.bounded(8, 12)
        private val cancellations = NativeTasks.bounded(2, 4)
    }
}
