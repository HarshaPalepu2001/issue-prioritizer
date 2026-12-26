package com.fieldtrip.technician

import java.net.URI

/** A bearer token may go only to this installation's exact HTTPS API. */
class BridgePolicy(baseUrl: String) {
    val base = URI(baseUrl.trimEnd('/'))
    val origin = "${base.scheme}://${base.rawAuthority}"
    init { require(base.scheme == "https" && base.host != null && base.userInfo == null && base.rawQuery == null && base.fragment == null && base.path.length > 1) { "Configure a valid HTTPS technician URL before building." } }
    fun page(url: String?): Boolean = runCatching {
        val u = URI(url ?: "")
        u.scheme == "https" && u.host == base.host && u.port == base.port && u.userInfo == null &&
            u.rawPath.trimEnd('/') == base.rawPath && u.rawQuery == null
    }.getOrDefault(false)
    fun api(method: String, path: String): Boolean {
        val clean = path.substringBefore('?')
        if (clean.contains('%') || clean.contains('\\') || clean.contains("..") || path.contains('#')) return false
        val uri = runCatching { URI(path) }.getOrNull() ?: return false
        val query = uri.rawQuery
        if (query != null) {
            if (method != "GET" || clean != "/api/jobs") return false
            val parameters = query.split('&')
            if (parameters.size > 8 || parameters.any { part ->
                val name = part.substringBefore('=')
                name !in setOf("order", "lat", "lon", "acc", "at", "facts", "nav") || part.length > 240
            }) return false
            // "This page asks where Navigate goes": said once, with this value, or not at all.
            val nav = parameters.filter { it.substringBefore('=') == "nav" }
            if (nav.isNotEmpty() && nav != listOf("nav=2")) return false
        }
        if (method == "GET") return clean in setOf("/api/me", "/api/jobs", "/api/places") ||
            Regex("/api/jobs/[A-Z][A-Z0-9_]+-[0-9]+/(transitions|navigation|forms/[A-Za-z0-9-]{1,64})").matches(clean)
        if (method != "POST") return false
        return clean in setOf("/api/preferences", "/api/places", "/api/round-trip", "/api/day/start", "/api/day/end") ||
            Regex("/api/jobs/[A-Z][A-Z0-9_]+-[0-9]+/(transition|attachments|forms|forms/[A-Za-z0-9-]{1,64}|comment|arrive)").matches(clean)
    }
    companion object {
        fun callbackCode(url: String): String? = runCatching {
            val u = URI(url)
            if (u.scheme != "fieldtrip" || u.host != "signin" || u.userInfo != null || u.port != -1 || !u.path.isNullOrEmpty() || u.fragment != null) return null
            Regex("code=([A-Za-z0-9_-]{43})").matchEntire(u.rawQuery ?: "")?.groupValues?.get(1)
        }.getOrNull()
    }
}
