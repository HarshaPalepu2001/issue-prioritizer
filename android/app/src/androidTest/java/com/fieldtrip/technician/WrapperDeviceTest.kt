package com.fieldtrip.technician

import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class WrapperDeviceTest {
    private val validHeaders = mapOf(
        "Content-Type" to "text/html; charset=utf-8",
        "Content-Security-Policy" to "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "X-Content-Type-Options" to "nosniff",
        "Referrer-Policy" to "no-referrer"
    )
    private fun evaluate(scenario: ActivityScenario<MainActivity>, script: String): String {
        val values = LinkedBlockingQueue<String>()
        scenario.onActivity { activity ->
            val field = MainActivity::class.java.getDeclaredField("web").apply { isAccessible = true }
            (field.get(activity) as WebView).evaluateJavascript(script) { values.offer(it) }
        }
        return values.poll(10, TimeUnit.SECONDS) ?: error("WebView did not answer")
    }
    @Test fun actualTechnicianPageUsesNativeSessionWithoutAJavaScriptToken() {
        val html = InstrumentationRegistry.getInstrumentation().context.assets.open("technician.html").bufferedReader().use { it.readText() }
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val cacheFile = File(context.cacheDir, "technician-page-v1.cache")
        val hadCache = cacheFile.exists()
        val previousCache = if (hadCache) cacheFile.readBytes() else null
        try {
            // Ensure initial MainActivity.onCreate() loadUrl cannot stall on cold network before loadDataWithBaseURL.
            NativeController.get(context).pageCache.save(CachedPage(BuildConfig.TECHNICIAN_URL.trimEnd('/'), html.toByteArray(Charsets.UTF_8), validHeaders))
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.onActivity { activity ->
                    val field = MainActivity::class.java.getDeclaredField("web").apply { isAccessible = true }
                    val web = field.get(activity) as WebView
                    web.stopLoading()
                    web.loadDataWithBaseURL(BuildConfig.TECHNICIAN_URL, html, "text/html", "UTF-8", BuildConfig.TECHNICIAN_URL)
                }
                val deadline = System.currentTimeMillis() + 15000
                var visible = false
                while (System.currentTimeMillis() < deadline) {
                    if (evaluate(scenario, "Boolean(window.__fieldTripWrapperVersion===1 && document.getElementById('signedOut') && !document.getElementById('signedOut').classList.contains('hidden'))") == "true") { visible = true; break }
                    Thread.sleep(100)
                }
                assertTrue("Native session did not open the actual sign-in page", visible)
                assertEquals("null", evaluate(scenario, "localStorage.getItem('fs_session')"))
                assertEquals("true", evaluate(scenario, "typeof window.FieldTripNative.postMessage === 'function'"))
                val painted = CountDownLatch(1)
                scenario.onActivity { activity ->
                    val field = MainActivity::class.java.getDeclaredField("web").apply { isAccessible = true }
                    val web = field.get(activity) as WebView
                    if (web.parent == null) activity.setContentView(web)
                    web.requestApplyInsets()
                    web.postVisualStateCallback(1L, object : WebView.VisualStateCallback() {
                        override fun onComplete(requestId: Long) { painted.countDown() }
                    })
                }
                painted.await(5, TimeUnit.SECONDS)
                Thread.sleep(400)
                java.io.FileOutputStream(File(context.filesDir, "wrapper-signin.png")).use { out ->
                    InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out)
                }
            }
        } finally {
            if (previousCache != null) cacheFile.writeBytes(previousCache) else cacheFile.delete()
        }
    }
    @Test fun cachedShellLoadsThroughShouldInterceptRequestWithBridgeActive() {
        val html = InstrumentationRegistry.getInstrumentation().context.assets.open("technician.html").bufferedReader().use { it.readText() }
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val cacheFile = File(context.cacheDir, "technician-page-v1.cache")
        val previousCache = if (cacheFile.exists()) cacheFile.readBytes() else null
        try {
            assertTrue(NativeController.get(context).pageCache.save(CachedPage(BuildConfig.TECHNICIAN_URL.trimEnd('/'), html.toByteArray(Charsets.UTF_8), validHeaders)))
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                val deadline = System.currentTimeMillis() + 15000
                var ready = false
                while (System.currentTimeMillis() < deadline) {
                    if (evaluate(scenario, "Boolean(window.__fieldTripWrapperVersion===1 && document.getElementById('signedOut') && !document.getElementById('signedOut').classList.contains('hidden'))") == "true") { ready = true; break }
                    Thread.sleep(100)
                }
                assertTrue("Cached shell did not load through shouldInterceptRequest", ready)
                assertEquals("true", evaluate(scenario, "typeof window.FieldTripNative.postMessage === 'function'"))
            }
        } finally {
            if (previousCache != null) cacheFile.writeBytes(previousCache) else cacheFile.delete()
        }
    }
    @Test fun blockedWriteTaskDoesNotStallNativeOwnerOnDevice() {
        val controller = NativeController.get(InstrumentationRegistry.getInstrumentation().targetContext)
        val release = CountDownLatch(1)
        val writeStarted = CountDownLatch(1)
        val ownerRan = CountDownLatch(1)
        try {
            controller.tasks.submit(controller.tasks.writes, { }, { writeStarted.countDown(); release.await(); "ok" }) { }
            assertTrue(writeStarted.await(2, TimeUnit.SECONDS))
            controller.worker.execute { ownerRan.countDown() }
            assertTrue("Blocked write stalled NativeController.worker", ownerRan.await(1, TimeUnit.SECONDS))
        } finally { release.countDown() }
    }
    @Test fun queueSurvivesReopenAndAcknowledgesOnlyTheSelectedTrip() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        var queue = PointQueue(context)
        queue.clear()
        for (sequence in listOf(3, 1, 2)) queue.append("trip-a", JSONObject().put("sequence", sequence))
        queue.append("trip-b", JSONObject().put("sequence", 1))
        queue.close(); queue = PointQueue(context)
        assertEquals(1L, queue.batch("trip-a").getJSONObject(0).getLong("sequence"))
        queue.acknowledge("trip-a", 2)
        assertEquals(3L, queue.batch("trip-a").getJSONObject(0).getLong("sequence"))
        assertEquals(1, queue.batch("trip-b").length())
        queue.clear(); queue.close()
    }
    @Test fun staleQueueRowsExpireEvenWhenNoNewFixArrives() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        var clock = 1000L
        val queue = PointQueue(context) { clock }
        queue.clear(); queue.append("trip-expired", JSONObject().put("sequence", 1))
        clock += 86400001
        assertEquals(1, queue.prune())
        assertNull(queue.firstTrip())
        queue.close()
    }
    @Test fun interruptedTripRefusesSignOutAndLateAccountReplacementBeforeNetwork() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val controller = NativeController.get(context)
        controller.worker.submit {
            val previousTrip = controller.store.get("trip")
            val previousSession = controller.store.get("session")
            val previousStart = controller.store.get("startIntent")
            try {
                controller.store.set("session", null)
                controller.store.set("startIntent", null)
                controller.store.set("trip", JSONObject().put("id", "trip-interrupted").put("issueKey", "TEST-77").put("phase", "interrupted").toString())
                val signout = runCatching { controller.signOut() }.exceptionOrNull()
                assertEquals("End your trip before signing out.", signout?.message)
                val replacement = runCatching { controller.acceptSession("unexpected-new-session") }.exceptionOrNull()
                assertEquals("End your trip before changing sign-in.", replacement?.message)
                assertNull(controller.store.get("session"))
                assertEquals("trip-interrupted", controller.localTrip()?.optString("id"))
            } finally {
                controller.store.set("trip", previousTrip); controller.store.set("session", previousSession); controller.store.set("startIntent", previousStart)
            }
        }.get(10, TimeUnit.SECONDS)
    }
    @Test fun pendingStartRemainsVisibleWhenItsServerResponseWasLost() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val controller = NativeController.get(context)
        val previousTrip = controller.store.get("trip")
        val previousIntent = controller.store.get("startIntent")
        try {
            controller.store.set("trip", null)
            controller.store.set("startIntent", JSONObject().put("issueKey", "TEST-77").put("operationId", "pending-start-12345").toString())
            val visible = controller.status(false).getJSONObject("trip")
            assertEquals("TEST-77", visible.getString("issueKey"))
            assertEquals("starting", visible.getString("phase"))
        } finally { controller.store.set("trip", previousTrip); controller.store.set("startIntent", previousIntent) }
    }
    @Test fun pendingStartOverridesStaleTerminalTripWithStartCapture() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val controller = NativeController.get(context)
        val previousTrip = controller.store.get("trip")
        val previousIntent = controller.store.get("startIntent")
        try {
            controller.store.set("trip", JSONObject().put("id", "trip-old").put("issueKey", "TEST-70").put("phase", "ended").put("startOperation", "old-op").put("startCapture", JSONObject().put("at", "2026-12-09T10:00:00Z")).toString())
            controller.store.set("startIntent", JSONObject().put("issueKey", "TEST-78").put("operationId", "pending-start-67890").toString())
            val visible = controller.status(false).getJSONObject("trip")
            assertEquals("TEST-78", visible.getString("issueKey"))
            assertEquals("starting", visible.getString("phase"))
            assertEquals("pending-start-67890", visible.getString("operationId"))
        } finally { controller.store.set("trip", previousTrip); controller.store.set("startIntent", previousIntent) }
    }
}
