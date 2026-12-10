package com.fieldtrip.technician

import android.Manifest
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.TimeUnit

/** Isolated OS lifecycle check: seed an already-accepted trip and keep the
 * emulator offline. This is deliberately not a live Jira acceptance test. */
@RunWith(AndroidJUnit4::class)
class TripServiceDeviceTest {
    private fun shell(command: String) {
        val descriptor = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command)
        ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { it.readBytes() }
    }
    @Test fun foregroundLocationServiceSurvivesHomeAndScreenLock() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val controller = NativeController.get(context)
        val cacheFile = File(context.cacheDir, "technician-page-v1.cache")
        val previousCache = if (cacheFile.exists()) cacheFile.readBytes() else null
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.ACCESS_COARSE_LOCATION)
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.ACCESS_FINE_LOCATION)
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        shell("svc wifi disable"); shell("svc data disable")
        cacheFile.delete()
        try {
            controller.worker.submit {
                controller.store.set("session", "isolated-emulator-fixture")
                controller.store.set("interruption", null)
                controller.store.set("trip", JSONObject().put("id", "trip-device-fixture").put("issueKey", "TEST-1").put("phase", "active").put("owned", true).put("sequence", 0).toString())
            }.get(10, TimeUnit.SECONDS)
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.onActivity { controller.startService() }
                val deadline = SystemClock.elapsedRealtime() + 10000
                while (controller.service == null && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100)
                assertNotNull("Foreground service was not created", controller.service)
                shell("input keyevent 3"); shell("input keyevent 223")
                SystemClock.sleep(2000)
                assertNotNull("Screen lock stopped the foreground service", controller.service)
                assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION, controller.service!!.foregroundServiceType)
                assertEquals("active", controller.localTrip()!!.getString("phase"))
            }
        } finally {
            controller.stopService()
            controller.store.set("session", null); controller.store.set("trip", null); controller.store.set("interruption", null)
            controller.worker.submit { PointQueue(context).apply { clear(); close() } }.get(45, TimeUnit.SECONDS)
            if (previousCache != null) cacheFile.writeBytes(previousCache) else cacheFile.delete()
            shell("input keyevent 224"); shell("wm dismiss-keyguard"); shell("svc wifi enable"); shell("svc data enable")
            val cm = context.getSystemService(ConnectivityManager::class.java)
            val onlineBy = SystemClock.elapsedRealtime() + 15000
            while (SystemClock.elapsedRealtime() < onlineBy) {
                val caps = cm.getNetworkCapabilities(cm.activeNetwork)
                if (caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) break
                SystemClock.sleep(250)
            }
        }
    }
    @Test fun stoppingTripServiceImmediatelyAfterStartDoesNotCrashForegroundContract() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val controller = NativeController.get(context)
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.ACCESS_COARSE_LOCATION)
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.ACCESS_FINE_LOCATION)
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        val cacheFile = File(context.cacheDir, "technician-page-v1.cache")
        val previousCache = if (cacheFile.exists()) cacheFile.readBytes() else null
        cacheFile.delete()
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.onActivity {
                    controller.startService()
                    controller.stopService()
                }
                val deadline = SystemClock.elapsedRealtime() + 5000
                while ((controller.service != null || SystemClock.elapsedRealtime() < deadline - 3500) && SystemClock.elapsedRealtime() < deadline) {
                    SystemClock.sleep(100)
                }
                assertNull("Deferred stop should shut down TripService after startForeground()", controller.service)
            }
        } finally {
            controller.stopService()
            if (previousCache != null) cacheFile.writeBytes(previousCache) else cacheFile.delete()
        }
    }
}
