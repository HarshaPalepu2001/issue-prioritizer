package com.fieldtrip.technician

import org.json.JSONObject
import java.net.URL

class ApiFailure(val status: Int, message: String, val code: String = "", val retryable: Boolean = status >= 500 || status == 409 || status == 429, val data: JSONObject = JSONObject()) : Exception(message)

class ApiClient internal constructor(
    private val policy: BridgePolicy,
    private val readSession: () -> String?,
    private val exchange: (URL, String, Map<String, String>, ByteArray?) -> HttpResult
) {
    constructor(policy: BridgePolicy, store: SecureStore) : this(
        policy,
        { store.get("session") },
        { url, method, headers, body -> HttpTransport().exchange(url, method, headers, body) }
    )
    /** Native-owned paths are fixed by callers; web requests pass BridgePolicy
     * first. A concurrent read is bound to its captured session, never a newer one. */
    fun request(method: String, path: String, body: JSONObject? = null, authenticated: Boolean = true, session: String? = readSession()): JSONObject {
        require(path.startsWith('/') && !path.startsWith("//") && !path.contains("..") && !path.contains('\\'))
        val headers = mutableMapOf("Accept" to "application/json")
        if (authenticated) headers["Authorization"] = "Bearer " + (session ?: throw ApiFailure(401, "Please sign in with Atlassian."))
        if (body != null) headers["Content-Type"] = "application/json"
        val response = exchange(URL(policy.base.toString() + path), method, headers, body?.toString()?.toByteArray(Charsets.UTF_8))
        val data = runCatching { JSONObject(String(response.bytes, Charsets.UTF_8).ifBlank { "{}" }) }
            .getOrElse { throw ApiFailure(502, "The server did not return a valid response.", "INVALID_RESPONSE", true) }
        if (response.retryAfterSeconds != null && !data.has("retryAfter")) data.put("retryAfter", response.retryAfterSeconds)
        if (response.status == 429 && !data.has("retryable")) data.put("retryable", true)
        return JSONObject().put("status", response.status).put("body", data)
    }
    fun checked(method: String, path: String, body: JSONObject? = null, authenticated: Boolean = true): JSONObject {
        val response = request(method, path, body, authenticated)
        val status = response.getInt("status")
        val data = response.getJSONObject("body")
        if (status !in 200..299) throw ApiFailure(status, data.optString("error", "Request failed ($status)."), data.optString("code"), data.optBoolean("retryable", status >= 500 || status == 409 || status == 429), data)
        return data
    }
}
