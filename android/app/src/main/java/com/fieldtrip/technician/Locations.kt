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
    fun fresh(): JSONObject {
        val future = CompletableFuture<Location>()
        var listener: LocationListener? = null
        Handler(Looper.getMainLooper()).post {
            try {
                listener = listen { point ->
                    if (mock(point)) { future.completeExceptionally(Exception("Mock location is enabled. Turn it off before starting a trip.")); return@listen }
                    if (android.os.SystemClock.elapsedRealtimeNanos() - point.elapsedRealtimeNanos <= 30000000000L && !mock(point) && point.hasAccuracy() && point.accuracy <= 100) future.complete(point)
                }
            } catch (error: Exception) { future.completeExceptionally(error) }
        }
        try { return point(future.get(30, TimeUnit.SECONDS)) }
        catch (error: java.util.concurrent.ExecutionException) { throw (error.cause as? Exception ?: error) }
        catch (_: java.util.concurrent.TimeoutException) { throw Exception("Could not get a GPS fix in time. Check location signal and try again.") }
        finally { Handler(Looper.getMainLooper()).post { listener?.let { stop(it) } } }
    }
    companion object {
        @Suppress("DEPRECATION") fun mock(point: Location): Boolean = if (Build.VERSION.SDK_INT >= 31) point.isMock else point.isFromMockProvider
        fun point(location: Location): JSONObject = JSONObject().put("latitude", location.latitude).put("longitude", location.longitude)
            .put("accuracy", location.accuracy.toDouble()).put("recordedAt", Instant.ofEpochMilli(location.time).toString()).put("isMock", mock(location))
    }
}
