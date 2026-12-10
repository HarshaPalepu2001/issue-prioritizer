package com.fieldtrip.technician

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ApiClientTest {
    private val policy = BridgePolicy("https://app.example/x1/token")

    @Test fun rejectsRelativeBypassAndMissingSessionBeforeNetwork() {
        var calls = 0
        val client = ApiClient(policy, { null }) { _, _, _, _ -> calls++; HttpResult(200, "{}".toByteArray(), emptyMap(), null) }
        try { client.request("GET", "//evil.example/api/me", session = "tok"); fail("Allowed protocol-relative path") } catch (_: IllegalArgumentException) {}
        try { client.request("GET", "/api/../secret", session = "tok"); fail("Allowed dot-dot path") } catch (_: IllegalArgumentException) {}
        try { client.request("GET", "/api/me", authenticated = true); fail("Allowed missing session") }
        catch (error: ApiFailure) { assertEquals(401, error.status) }
        assertEquals(0, calls)
    }

    @Test fun sendsBearerOnlyToPolicyBaseAndPropagatesRateLimitAndInvalidJson() {
        var capturedUrl = ""
        var capturedAuth = ""
        var nextResult = HttpResult(429, """{"error":"Slow down","code":"RATE_LIMIT"}""".toByteArray(), emptyMap(), 17L)
        val client = ApiClient(policy, { "secret-tok" }) { url, _, headers, _ ->
            capturedUrl = url.toString()
            capturedAuth = headers["Authorization"] ?: ""
            nextResult
        }
        val reply = client.request("GET", "/api/jobs?facts=1")
        assertEquals("https://app.example/x1/token/api/jobs?facts=1", capturedUrl)
        assertEquals("Bearer secret-tok", capturedAuth)
        assertEquals(429, reply.getInt("status"))
        assertEquals(17L, reply.getJSONObject("body").getLong("retryAfter"))
        assertTrue(reply.getJSONObject("body").getBoolean("retryable"))

        try { client.checked("GET", "/api/jobs?facts=1"); fail("429 should fail checked()") }
        catch (error: ApiFailure) {
            assertEquals(429, error.status)
            assertEquals("RATE_LIMIT", error.code)
            assertTrue(error.retryable)
        }

        nextResult = HttpResult(200, "not-json".toByteArray(), emptyMap(), null)
        try { client.request("GET", "/api/me"); fail("Invalid JSON should fail") }
        catch (error: ApiFailure) {
            assertEquals(502, error.status)
            assertEquals("INVALID_RESPONSE", error.code)
            assertTrue(error.retryable)
        }
    }
}
