package com.fieldtrip.technician
import org.junit.Assert.*
import org.junit.Test

class BridgePolicyTest {
    private val policy = BridgePolicy("https://app.example/x1/token")
    @Test fun onlyExactHttpsPageHasNativePrivileges() {
        assertTrue(policy.page("https://app.example/x1/token"))
        assertFalse(policy.page("https://app.example/x1/other"))
        assertFalse(policy.page("https://app.example/x1/token/evil"))
        assertFalse(policy.page("https://app.example.evil/x1/token"))
        assertFalse(policy.page("http://app.example/x1/token"))
        assertFalse(policy.page("https://user@app.example/x1/token"))
    }
    @Test fun onlyKnownRelativeApiPathsCanCarrySession() {
        assertTrue(policy.api("GET", "/api/jobs?lat=12&lon=77"))
        assertTrue(policy.api("GET", "/api/jobs?at=2026-12-09T10%3A00%3A00.000Z&acc=12"))
        assertFalse(policy.api("GET", "/api/jobs?redirect=https%3A%2F%2Fevil.example"))
        assertTrue(policy.api("POST", "/api/jobs/FV-12/attachments"))
        assertFalse(policy.api("GET", "https://evil.example/api/me"))
        assertFalse(policy.api("POST", "/api/../auth/start"))
        assertFalse(policy.api("GET", "/api/jobs%2f..%2fme"))
        assertFalse(policy.api("DELETE", "/api/me"))
        assertFalse(policy.api("POST", "/api/mobile/trip/start")) // trip lifecycle is native-only
    }
    @Test fun freshJobFactsAreAllowedWithoutOpeningAnyOtherQuerySurface() {
        assertTrue(policy.api("GET", "/api/jobs?order=priority&facts=1"))
        assertTrue(policy.api("GET", "/api/jobs?order=distance&facts=1&lat=12&lon=77&acc=5&at=2026-12-11T10%3A00%3A00Z"))
        assertFalse(policy.api("POST", "/api/jobs?facts=1"))
        assertFalse(policy.api("GET", "/api/me?facts=1"))
        assertFalse(policy.api("GET", "/api/jobs?facts=1&redirect=evil"))
    }
    @Test fun callbackRejectsForeignHostOrUnexpectedParameters() {
        assertEquals("c".repeat(43), BridgePolicy.callbackCode("fieldtrip://signin?code=" + "c".repeat(43)))
        assertNull(BridgePolicy.callbackCode("fieldtrip://evil?code=" + "c".repeat(43)))
        assertNull(BridgePolicy.callbackCode("fieldtrip://signin?code=short"))
        assertNull(BridgePolicy.callbackCode("fieldtrip://signin?code=" + "c".repeat(43) + "&redirect=https://evil"))
        assertNull(BridgePolicy.callbackCode("fieldtrip://signin/extra?code=" + "c".repeat(43)))
        assertNull(BridgePolicy.callbackCode("fieldtrip://signin?code=" + "c".repeat(43) + "#frag"))
    }
    @Test fun allowedPostRoutesAndStrictRejectionsMatchServerBoundary() {
        for (path in listOf(
            "/api/preferences", "/api/places", "/api/round-trip", "/api/day/start", "/api/day/end",
            "/api/jobs/FV-12/transition", "/api/jobs/FV-12/attachments", "/api/jobs/FV-12/forms",
            "/api/jobs/FV-12/forms/abc-123", "/api/jobs/FV-12/comment", "/api/jobs/FV-12/arrive"
        )) assertTrue("Expected allowed POST $path", policy.api("POST", path))
        for (path in listOf(
            "/api/signout", "/api/location", "/api/jobs/FV-12/start-trip", "/api/jobs/FV-12/end-trip",
            "/api/mobile/trip/points", "/api/jobs/FV-12/transitions", "/api/jobs/FV-12/comment#frag",
            "/api/jobs?", "/api/jobs?order=best&unknown=1"
        )) assertFalse("Expected rejected POST/GET $path", policy.api(if (path.startsWith("/api/jobs?")) "GET" else "POST", path))
    }
}
