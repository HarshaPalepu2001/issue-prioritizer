package com.fieldtrip.technician

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.view.ViewGroup
import android.webkit.*
import android.widget.TextView
import androidx.core.content.FileProvider
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom
import android.util.Base64

/** One trusted hosted app, one restricted message bridge, external browser
 * OAuth. No bearer token is ever injected into page JavaScript. */
class MainActivity : Activity() {
    private lateinit var controller: NativeController
    private lateinit var web: WebView
    private var pendingPermission: (() -> Unit)? = null
    private var deniedPermission: (() -> Unit)? = null
    private var picker: ValueCallback<Array<Uri>>? = null
    private var photo: Uri? = null
    @Volatile private var pageUpdateAvailable = false
    @Volatile private var mainFrameError = false
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        try { controller = NativeController.get(this) }
        catch (_: Exception) { setContentView(TextView(this).apply { setText(R.string.error_missing_url); setPadding(24, 48, 24, 24) }); return }
        web = WebView(this)
        web.layoutParams = android.widget.FrameLayout.LayoutParams(-1, -1)
        web.setOnApplyWindowInsetsListener { view, insets ->
            val lp = view.layoutParams as android.widget.FrameLayout.LayoutParams
            @Suppress("DEPRECATION")
            lp.setMargins(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            view.layoutParams = lp
            insets
        }
        web.settings.apply {
            javaScriptEnabled = true; domStorageEnabled = true
            allowFileAccess = false; allowContentAccess = true // only user-chosen chooser URIs
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(true); javaScriptCanOpenWindowsAutomatically = false
            setGeolocationEnabled(false) // native fixes only; no second browser duty watcher
            userAgentString += " FieldTripAndroid/1"
        }
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            setContentView(TextView(this).apply { setText(R.string.error_update_webview); setPadding(24, 48, 24, 24) }); return
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "FieldTripNative", setOf(controller.policy.origin)) { view, message, origin, mainFrame, reply ->
                if (!mainFrame || origin.toString().trimEnd('/') != controller.policy.origin || !controller.policy.page(view.url)) return@addWebMessageListener
                try {
                    val request = JSONObject(message.data ?: "{}")
                    val id = request.getString("id"); require(id.length in 1..100)
                    dispatch(request, reply)
                } catch (_: Exception) { /* Untrusted/malformed messages receive no privilege. */ }
            }
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.isForMainFrame && controller.policy.page(request.url.toString())) return false
                if (request.isForMainFrame) openExternal(request.url)
                return true
            }
            override fun onReceivedSslError(view: WebView, handler: android.webkit.SslErrorHandler, error: android.net.http.SslError) { handler.cancel() }
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (!request.isForMainFrame || request.method != "GET" || !controller.policy.page(request.url.toString())) return null
                val installation = controller.policy.base.toString()
                // The versioned record keeps CSP/security headers with the shell;
                // legacy HTML-only caches cannot supply those guarantees.
                val cache = controller.pageCache
                val page = cache.load(controller.pageUpdates, {
                    val response = HttpTransport(deadlineMs = 15000).exchange(java.net.URL(installation), "GET", mapOf("Accept" to "text/html"))
                    check(response.status == 200) { "Page unavailable" }
                    val safeHeaders = response.headers.filterKeys { it.lowercase() in setOf("content-type", "content-security-policy", "x-content-type-options", "referrer-policy", "permissions-policy", "cache-control") }
                    CachedPage(installation, response.bytes, safeHeaders)
                }) {
                    pageUpdateAvailable = true
                    runOnUiThread {
                        if (!isDestroyed) android.widget.Toast.makeText(this@MainActivity, "An app update is ready. Reopen Field Trip when finished.", android.widget.Toast.LENGTH_LONG).show()
                    }
                } ?: return null
                return WebResourceResponse("text/html", "UTF-8", 200, "OK", page.headers, page.bytes.inputStream())
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) mainFrameError = true
            }
            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
                if (request.isForMainFrame && errorResponse.statusCode >= 400) mainFrameError = true
            }
            override fun onPageFinished(view: WebView, url: String) {
                if (!controller.policy.page(url)) return
                if (mainFrameError) {
                    setContentView(TextView(this@MainActivity).apply { setText(R.string.error_page_unavailable); setPadding(24, 48, 24, 24) })
                    return
                }
                view.evaluateJavascript("window.__fieldTripWrapperVersion === 1") { compatible ->
                    if (compatible != "true") setContentView(TextView(this@MainActivity).apply {
                        setText(R.string.error_backend_not_deployed); setPadding(24, 48, 24, 24)
                    })
                }
            }
            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                if (!controller.policy.page(url)) { view.stopLoading(); openExternal(Uri.parse(url)); return }
                mainFrameError = false
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                if (!controller.policy.page(view.url)) return false
                picker?.onReceiveValue(null); picker = callback
                val pick = Intent(Intent.ACTION_OPEN_DOCUMENT).apply { addCategory(Intent.CATEGORY_OPENABLE); type = if (params.acceptTypes.any { it.startsWith("image/") }) "image/*" else "*/*"; putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) }
                val camera = if (pick.type == "image/*") runCatching {
                    val directory = File(cacheDir, "photos").apply { mkdirs() }
                    photo = FileProvider.getUriForFile(this@MainActivity, "$packageName.files", File.createTempFile("visit-", ".jpg", directory))
                    Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply { putExtra(MediaStore.EXTRA_OUTPUT, photo); addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }
                }.getOrNull() else null
                val chooser = Intent.createChooser(pick, "Add visit evidence")
                if (camera != null && camera.resolveActivity(packageManager) != null) chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camera))
                @Suppress("DEPRECATION")
                startActivityForResult(chooser, 21)
                return true
            }
            override fun onCreateWindow(view: WebView, dialog: Boolean, gesture: Boolean, result: android.os.Message): Boolean {
                if (!gesture) return false
                val popup = WebView(this@MainActivity)
                popup.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean { openExternal(request.url); v.destroy(); return true }
                }
                (result.obj as WebView.WebViewTransport).webView = popup; result.sendToTarget(); return true
            }
        }
        setContentView(web)
        web.loadUrl(controller.policy.base.toString())
        if (Build.VERSION.SDK_INT >= 33) onBackInvokedDispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goBack() }
        handleCallback(intent)
    }
    private fun respond(reply: JavaScriptReplyProxy, id: String, result: JSONObject? = null, error: Exception? = null) {
        val response = JSONObject().put("id", id)
        if (error == null) response.put("result", result ?: JSONObject())
        else response.put("error", error.message ?: "The action could not be completed. Try again.")
        runOnUiThread {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                runCatching { reply.postMessage(response.toString()) }
            }
        }
    }
    private fun dispatch(request: JSONObject, reply: JavaScriptReplyProxy) {
        val id = request.getString("id"); val command = request.getString("command")
        val args = request.optJSONObject("args") ?: JSONObject()
        // Bind intent before any permission dialog or owner queue wait. A queued
        // write from an old page must never run as a newly signed-in account.
        val dispatchedSession = controller.store.get("session")
        val dispatchedTripId = controller.localTrip()?.optString("id")
        val run = {
            controller.worker.execute {
                try {
                    // Capture credentials on the owner. Reads retain this token and
                    // cannot clear/overwrite a session accepted while they run.
                    val session = dispatchedSession
                    val tripId = dispatchedTripId
                    val guard = {
                        check(!isDestroyed) { "This screen was closed. Try again." }
                        check(controller.store.get("session") == session) { "Sign-in changed. Refresh and try again." }
                        if (command in setOf("tripEnd", "tripResume")) check(controller.localTrip()?.optString("id") == tripId) { "The trip changed. Refresh and try again." }
                    }
                    if (command !in setOf("capabilities", "session")) guard()
                    val complete: (Result<JSONObject>) -> Unit = { result ->
                        result.fold({ respond(reply, id, it) }, { respond(reply, id, error = it as? Exception ?: Exception(it)) })
                    }
                    if (command == "api") {
                        val method = args.getString("method"); val path = args.getString("path")
                        require(controller.policy.api(method, path)) { "This API request is not allowed from the page." }
                        val requestApi = { controller.api.request(method, path, args.optJSONObject("body"), session = session) }
                        val apply: (Result<JSONObject>) -> Unit = { result ->
                            if (result.getOrNull()?.optInt("status") == 401) { controller.interruptLocally(); controller.store.set("session", null) }
                            complete(result)
                        }
                        val lane = if (method == "GET") controller.tasks.reads else controller.tasks.writes
                        controller.tasks.submit(lane, guard, requestApi, apply)
                        return@execute
                    }
                    if (command in setOf("location", "tripStart", "tripEnd", "tripResume")) {
                        controller.tasks.submit(controller.tasks.fixes, guard, { controller.locations.fresh(args.optDouble("maxAccuracyM", Locations.DEFAULT_TARGET_M)) }) { result ->
                            val reading = result.getOrNull()
                            if (reading == null) complete(result)
                            else if (command == "location") complete(result)
                            else runOnUiThread {
                                try {
                                    guard()
                                    if (command in setOf("tripStart", "tripResume")) controller.startService()
                                    controller.worker.execute {
                                        try {
                                            guard()
                                            val response = when (command) {
                                                "tripStart" -> controller.start(args.getString("issueKey"), reading)
                                                "tripEnd" -> controller.end(reading)
                                                else -> controller.resume(reading)
                                            }
                                            respond(reply, id, response)
                                        } catch (error: Exception) {
                                            if (command in setOf("tripStart", "tripResume") && controller.localTrip()?.optString("phase") != "active") controller.stopService()
                                            respond(reply, id, error = error)
                                        }
                                    }
                                } catch (error: Exception) { respond(reply, id, error = error) }
                            }
                        }
                        return@execute
                    }
                    val result = when (command) {
                        // visitNavigation: the page may ask where Navigate goes (BridgePolicy). Without it the page does not.
                        "capabilities" -> JSONObject().put("version", 1).put("visitNavigation", true).put("pageUpdateAvailable", pageUpdateAvailable)
                        "session" -> JSONObject().put("signedIn", controller.store.get("session") != null).put("version", 1).put("visitNavigation", true).put("pageUpdateAvailable", pageUpdateAvailable)
                        "signIn" -> beginSignIn()
                        "tripStatus" -> controller.status(args.optBoolean("reconcile"))
                        "tripInterrupt" -> controller.interrupt()
                        "tripAbandon" -> controller.abandon(args.getString("tripId"))
                        "signOut" -> controller.signOut()
                        else -> throw Exception("This page needs a newer Field Trip app.")
                    }
                    respond(reply, id, result)
                } catch (error: Exception) { respond(reply, id, error = error) }
            }
        }
        if (command in setOf("location", "tripStart", "tripEnd", "tripResume")) ensureLocation(run, command in setOf("tripStart", "tripResume")) { respond(reply, id, error = Exception("Allow precise location and trip notifications to continue.")) }
        else run()
    }
    private fun ensureLocation(action: () -> Unit, notification: Boolean, denied: () -> Unit) {
        val notificationAllowed = !notification || Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (controller.locations.allowed() && notificationAllowed) { action(); return }
        if (pendingPermission != null) { denied(); return }
        pendingPermission = action; deniedPermission = denied
        val permissions = mutableListOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)
        if (notification && Build.VERSION.SDK_INT >= 33) permissions.add(Manifest.permission.POST_NOTIFICATIONS)
        requestPermissions(permissions.toTypedArray(), 20)
    }
    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        if (code == 20) {
            val next = pendingPermission; val denied = deniedPermission; pendingPermission = null; deniedPermission = null
            if (controller.locations.allowed() && (Build.VERSION.SDK_INT < 33 || !permissions.contains(Manifest.permission.POST_NOTIFICATIONS) || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)) next?.invoke() else denied?.invoke()
        }
    }
    private fun beginSignIn(): JSONObject {
        check(!TripRecovery.blocksLeaving(controller.visibleTrip()?.optString("phase"))) { "End your trip before changing sign-in." }
        val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val verifier = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        val challenge = Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        controller.store.set("verifier", verifier); controller.store.set("signinAt", System.currentTimeMillis().toString())
        runOnUiThread { openExternal(Uri.parse(controller.policy.base.toString() + "/auth/mobile?challenge=" + challenge)) }
        return JSONObject().put("opened", true)
    }
    private fun handleCallback(intent: Intent?) {
        val code = intent?.dataString?.let { BridgePolicy.callbackCode(it) } ?: return
        val verifier = controller.store.get("verifier") ?: return
        val at = controller.store.get("signinAt")?.toLongOrNull() ?: return
        if (System.currentTimeMillis() - at !in 0..600000) return
        controller.worker.execute {
            try {
                check(controller.store.get("verifier") == verifier && controller.store.get("signinAt")?.toLongOrNull() == at) { "This sign-in attempt was replaced." }
                val result = controller.api.checked("POST", "/auth/mobile-exchange", JSONObject().put("code", code).put("verifier", verifier).put("installationSecret", controller.store.installationSecret), false)
                controller.acceptSession(result.getString("sessionToken")); controller.store.set("verifier", null); controller.store.set("signinAt", null)
                runOnUiThread { web.evaluateJavascript("localStorage.removeItem('fs_saved_day'); location.reload();", null) }
            } catch (_: Exception) { runOnUiThread { android.widget.Toast.makeText(this, "Sign-in expired or could not be verified. Try again.", android.widget.Toast.LENGTH_LONG).show() } }
        }
        intent.data = null
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); if (::controller.isInitialized) handleCallback(intent) }
    private fun openExternal(uri: Uri) {
        if (uri.scheme !in setOf("https", "geo", "google.navigation", "mailto", "tel")) return
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)) }
    }
    @Suppress("GestureBackNavigation") // API 33+ registers OnBackInvokedCallback above; this callback serves Android 10–12.
    @Deprecated("Android compatibility callback") override fun onBackPressed() { goBack() }
    private fun goBack() { if (::web.isInitialized && web.canGoBack()) web.goBack() else moveTaskToBack(true) }
    @Deprecated("Android compatibility file chooser callback")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        super.onActivityResult(code, result, data)
        if (code == 21) {
            val uris = if (result != RESULT_OK) null else if (data?.clipData != null) Array(data.clipData!!.itemCount) { data.clipData!!.getItemAt(it).uri }
                else (data?.data ?: photo)?.let { arrayOf(it) }
            picker?.onReceiveValue(uris); picker = null; photo = null
        }
    }
    override fun onDestroy() { picker?.onReceiveValue(null); if (::web.isInitialized) web.destroy(); super.onDestroy() }
}
