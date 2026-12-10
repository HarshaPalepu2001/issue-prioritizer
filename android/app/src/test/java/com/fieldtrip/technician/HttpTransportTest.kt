package com.fieldtrip.technician

import org.junit.Assert.*
import org.junit.Test
import java.io.Closeable
import java.io.OutputStream
import java.net.ServerSocket
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

class HttpTransportTest {
    @Test fun totalDeadlineStopsAResponseThatKeepsSendingSmallChunks() {
        TestServer { _, output ->
            output.write("HTTP/1.1 200 OK\r\nContent-Length: 20\r\nConnection: close\r\n\r\n".toByteArray()); output.flush()
            repeat(20) { output.write('x'.code); output.flush(); Thread.sleep(60) }
        }.use { server ->
            val started = System.nanoTime()
            try { HttpTransport(deadlineMs = 180).exchange(server.url, "GET"); fail("Slow stream escaped the total deadline") }
            catch (error: ApiFailure) { assertEquals(504, error.status); assertEquals("TIMEOUT", error.code); assertTrue(error.retryable) }
            assertTrue((System.nanoTime() - started) / 1000000 < 1000)
        }
    }
    @Test fun safeGetRetriesOneShortRetryAfterButPostIsNeverReplayed() {
        val gets = AtomicInteger(); val posts = AtomicInteger()
        TestServer { method, output ->
            val count = if (method == "GET") gets.incrementAndGet() else posts.incrementAndGet()
            val status = if (count == 1) "429 Too Many Requests" else "200 OK"
            output.write("HTTP/1.1 $status\r\nRetry-After: 0\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}".toByteArray()); output.flush()
        }.use { server ->
            assertEquals(200, HttpTransport().exchange(server.url, "GET").status)
            assertEquals(2, gets.get())
            assertEquals(429, HttpTransport().exchange(server.url, "POST", body = "{}".toByteArray()).status)
            assertEquals(1, posts.get())
        }
    }
    @Test fun longRateLimitIsReturnedPromptlyWithRetryDelay() {
        val requests = AtomicInteger()
        TestServer { _, output ->
            requests.incrementAndGet()
            output.write("HTTP/1.1 429 Too Many Requests\r\nRetry-After: 120\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray()); output.flush()
        }.use { server ->
            val result = HttpTransport().exchange(server.url, "GET")
            assertEquals(429, result.status); assertEquals(120L, result.retryAfterSeconds); assertEquals(1, requests.get())
        }
    }
    @Test fun slowPostExceedsDeadlineAndNeverRetries() {
        val posts = AtomicInteger()
        TestServer { _, output ->
            posts.incrementAndGet()
            Thread.sleep(400)
            output.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}".toByteArray()); output.flush()
        }.use { server ->
            val started = System.nanoTime()
            try { HttpTransport(deadlineMs = 150).exchange(server.url, "POST", body = ByteArray(16384)); fail("Slow POST escaped deadline") }
            catch (error: ApiFailure) { assertEquals(504, error.status); assertEquals("TIMEOUT", error.code); assertTrue(error.retryable) }
            assertTrue((System.nanoTime() - started) / 1000000 < 1000)
            assertEquals(1, posts.get())
        }
    }
    @Test fun safeGetRetries503WithShortRetryAfterOnce() {
        val gets = AtomicInteger()
        TestServer { _, output ->
            val count = gets.incrementAndGet()
            val status = if (count == 1) "503 Service Unavailable" else "200 OK"
            output.write("HTTP/1.1 $status\r\nRetry-After: 0\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}".toByteArray()); output.flush()
        }.use { server ->
            assertEquals(200, HttpTransport().exchange(server.url, "GET").status)
            assertEquals(2, gets.get())
        }
    }
    @Test fun closedPortReturnsNetworkUnavailablePromptly() {
        val closed = ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))
        val port = closed.localPort
        closed.close()
        try { HttpTransport().exchange(URL("http://127.0.0.1:$port/"), "GET"); fail("Closed port did not fail") }
        catch (error: ApiFailure) { assertEquals(503, error.status); assertEquals("NETWORK_UNAVAILABLE", error.code); assertTrue(error.retryable) }
    }
}
private class TestServer(handler: (String, OutputStream) -> Unit) : Closeable {
    private val server = ServerSocket(0, 8, java.net.InetAddress.getByName("127.0.0.1"))
    private val executor = Executors.newCachedThreadPool()
    val url = URL("http://127.0.0.1:${server.localPort}/")
    init {
        executor.execute {
            while (!server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                executor.execute {
                    socket.use {
                        runCatching {
                            val reader = it.getInputStream().bufferedReader()
                            val method = reader.readLine().substringBefore(' ')
                            var length = 0
                            while (true) { val line = reader.readLine() ?: break; if (line.isEmpty()) break; if (line.startsWith("Content-Length:", true)) length = line.substringAfter(':').trim().toInt() }
                            repeat(length) { reader.read() }
                            handler(method, it.getOutputStream())
                        }
                    }
                }
            }
        }
    }
    override fun close() { server.close(); executor.shutdownNow() }
}
