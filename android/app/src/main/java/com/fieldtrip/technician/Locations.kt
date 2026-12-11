package com.fieldtrip.technician

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.time.Instant
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

class Locations(private val context: Context) {
    private val manager = context.getSystemService(LocationManager::class.java)
    fun allowed() = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    private fun providers() = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).filter { manager.isProviderEnabled(it) }
    fun listen(onFix: (Location) -> Unit): LocationListener {
        check(allowed()) { "Allow precise location to start a trip." }
        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) { onFix(location) }
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
            override fun onProviderEnabled(provider: String) {}
            override fun onProviderDisabled(provider: String) {}
        }
        val enabled = providers(); check(enabled.isNotEmpty()) { "Turn on your phone's location." }
        try { enabled.forEach { manager.requestLocationUpdates(it, 10000L, 0f, listener, Looper.getMainLooper()) } }
        catch (error: SecurityException) { manager.removeUpdates(listener); throw IllegalStateException("Location permission changed. Allow precise location and try again.", error) }
        return listener
    }
    fun stop(listener: LocationListener) { manager.removeUpdates(listener) }
    /**
     * One reading for a trip action. Listens to GPS and network until a reading is at least as
     * accurate as [targetM], or [waitMs] pass; then sends the most accurate one seen. The network
     * position usually arrives first and is coarse (about 100 m), so taking the first reading
     * never gave GPS time to answer (found on a real phone, 11 Dec).
     */
    fun fresh(targetM: Double = DEFAULT_TARGET_M, waitMs: Long = FIX_WAIT_MS): JSONObject {
        val target = if (targetM.isFinite() && targetM > 0) targetM else DEFAULT_TARGET_M
        val picker = FixPicker<Location>(target)
        val future = CompletableFuture<Location>()
        var listener: LocationListener? = null
        Handler(Looper.getMainLooper()).post {
            try {
                listener = listen { point ->
                    if (mock(point)) { future.completeExceptionally(Exception("Mock location is enabled. Turn it off before starting a trip.")); return@listen }
                    val ageNanos = android.os.SystemClock.elapsedRealtimeNanos() - point.elapsedRealtimeNanos
                    if (ageNanos > MAX_AGE_NANOS || !point.hasAccuracy()) return@listen
                    if (synchronized(picker) { picker.offer(point, point.accuracy.toDouble()) }) future.complete(point)
                }
            } catch (error: Exception) { future.completeExceptionally(error) }
        }
        try { return point(future.get(waitMs, TimeUnit.MILLISECONDS)) }
        catch (error: java.util.concurrent.ExecutionException) { throw (error.cause as? Exception ?: error) }
        catch (_: java.util.concurrent.TimeoutException) {
            val best = synchronized(picker) { picker.best }
            return point(best ?: throw Exception("Could not get a GPS fix in time. Check location signal and try again."))
        }
        finally { Handler(Looper.getMainLooper()).post { listener?.let { stop(it) } } }
    }
    companion object {
        const val DEFAULT_TARGET_M = 100.0
        const val FIX_WAIT_MS = 30_000L
        private const val MAX_AGE_NANOS = 30_000_000_000L
        @Suppress("DEPRECATION") fun mock(point: Location): Boolean = if (Build.VERSION.SDK_INT >= 31) point.isMock else point.isFromMockProvider
        fun point(location: Location): JSONObject = JSONObject().put("latitude", location.latitude).put("longitude", location.longitude)
            .put("accuracy", location.accuracy.toDouble()).put("recordedAt", Instant.ofEpochMilli(location.time).toString()).put("isMock", mock(location))
    }
}

/**
 * Chooses the reading a trip action sends: the first one at least as accurate as [targetM],
 * otherwise the most accurate one offered. Readings worse than [MAX_USABLE_M] are ignored.
 * Pure, so it is unit tested without a phone. Not thread-safe: callers synchronize.
 */
class FixPicker<T>(private val targetM: Double) {
    var best: T? = null
        private set
    private var bestAccuracy = Double.MAX_VALUE

    /** Offers a reading; true when it is good enough to send now. */
    fun offer(point: T, accuracyM: Double): Boolean {
        if (!accuracyM.isFinite() || accuracyM < 0 || accuracyM > MAX_USABLE_M) return false
        if (accuracyM < bestAccuracy) { best = point; bestAccuracy = accuracyM }
        return accuracyM <= targetM
    }

    companion object { const val MAX_USABLE_M = 1000.0 }
}
