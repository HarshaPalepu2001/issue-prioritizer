package com.fieldtrip.technician

import android.content.Context
import android.content.Intent
import android.location.Location
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit

/** One serial owner for operation receipts, collection and durable uploads.
 * Local Stop is authoritative until the technician explicitly resumes. */
class NativeController private constructor(private val context: Context) {
    val store = SecureStore(context)
    val policy = BridgePolicy(BuildConfig.TECHNICIAN_URL)
    val pageCache = PageCache(File(context.cacheDir, "technician-page-v1.cache"), policy.base.toString())
    val pageUpdates = NativeTasks.bounded(1, 1)
    val api = ApiClient(policy, store)
    val locations = Locations(context)
    val tasks = NativeTasks()
    val worker = tasks.owner
    private val queue = PointQueue(context)
    @Volatile var service: TripService? = null
    private val serviceGate = ForegroundServiceGate()
    @Volatile var lastError = ""
    private var nextUpload = 0L
    init {
        worker.scheduleWithFixedDelay({
            if (store.get("session") != null && System.currentTimeMillis() >= nextUpload) {
                try {
                    // A pending Stop must reach the server before old points.
                    syncInterruption()
                    if (queue.prune() > 0) warnHistory()
                    if (queue.firstTrip() != null) flush()
                    nextUpload = System.currentTimeMillis() + 15000
                } catch (error: Exception) {
                    lastError = error.message ?: "Location upload failed."
                    nextUpload = System.currentTimeMillis() + 30000
                    if (error is ApiFailure && error.status == 401) { interruptLocally(); store.set("session", null) }
                }
                service?.showStatus()
            }
        }, 5, 5, TimeUnit.SECONDS)
    }
    fun localTrip(): JSONObject? = store.get("trip")?.let { runCatching { JSONObject(it) }.getOrNull() }
    fun visibleTrip(): JSONObject? {
        val trip = localTrip()
        val pending = if (trip == null || trip.optString("phase") in listOf("ended", "abandoned", "rejected")) {
            store.get("startIntent")?.let { runCatching { JSONObject(it) }.getOrNull() }
        } else null
        return if (pending != null) {
            JSONObject()
                .put("issueKey", pending.optString("issueKey"))
                .put("operationId", pending.optString("operationId"))
                .put("phase", "starting")
                .put("owned", true)
        } else trip
    }
    private fun saveTrip(trip: JSONObject?) { store.set("trip", trip?.toString()) }
    private fun saveResult(result: JSONObject) {
        val trip = result.optJSONObject("trip")
        if (trip != null && result.has("owned")) trip.put("owned", result.optBoolean("owned"))
        saveTrip(trip)
    }
    private fun body(trip: JSONObject) = JSONObject().put("deviceId", store.deviceId).put("tripId", trip.getString("id"))
    private fun snapshot() = JSONObject().put("trip", visibleTrip() ?: JSONObject.NULL).put("error", lastError)
        .put("warning", store.get("historyWarning") ?: "").put("jobsVersion", store.get("jobsVersion")?.toLongOrNull() ?: JSONObject.NULL)
    private fun warnHistory() { store.set("historyWarning", "Some older route history is unavailable. Current location updates continue.") }
    fun acceptLocation(location: Location) {
        worker.execute {
            val trip = localTrip() ?: return@execute
            if (!trip.optBoolean("owned", true) || !TripRecovery.collect(trip.optString("phase"), store.get("interruption") != null)) return@execute
            if (Locations.mock(location)) { lastError = "Mock location detected. Sharing stopped."; interrupt(); return@execute }
            if (!location.hasAccuracy() || location.accuracy > 1000 ||
                android.os.SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos > 60000000000L ||
                location.time > System.currentTimeMillis() + 5000) return@execute
            val sequence = maxOf(store.get("sequence")?.toLongOrNull() ?: 0L, trip.optLong("sequence")) + 1
            store.set("sequence", sequence.toString())
            if (queue.append(trip.getString("id"), Locations.point(location).put("sequence", sequence))) warnHistory()
        }
    }
    private fun flush() {
        val tripId = queue.firstTrip() ?: return
        val points = queue.batch(tripId); if (points.length() == 0) return
        val through = points.getJSONObject(points.length() - 1).getLong("sequence")
        val current = localTrip()?.optString("id") == tripId
        try {
            val result = api.checked("POST", "/api/mobile/trip/points", JSONObject().put("deviceId", store.deviceId).put("tripId", tripId).put("points", points))
            queue.acknowledge(tripId, result.optLong("acknowledgedThrough", through))
            if (result.optInt("discarded") > 0) warnHistory()
            if (result.has("jobsVersion")) store.set("jobsVersion", result.optString("jobsVersion"))
            if (current) {
                // Never replace a locally stopped trip with active server state.
                if (store.get("interruption") == null) saveResult(result)
                if (localTrip()?.optString("phase") != "active") stopService()
            }
            lastError = ""
        } catch (error: ApiFailure) {
            if (TripRecovery.stopCurrentStream(error.status, error.code, current)) {
                val terminal = error.data.optJSONObject("trip") ?: localTrip()?.put("phase", "abandoned")
                saveTrip(terminal); stopService()
            }
            if (error.code == "INVALID_POINTS" || (!current && error.code in setOf("DEVICE_MISMATCH", "TRIP_TERMINAL", "NO_TRIP"))) {
                queue.acknowledge(tripId, through); warnHistory()
            }
            throw error
        }
    }
    fun start(issueKey: String, reading: JSONObject): JSONObject {
        val pending = store.get("startIntent")?.let { JSONObject(it) }
        val existing = localTrip()
        if (existing?.optString("phase") in listOf("active", "ending", "interrupted") && pending == null) throw Exception("End or release ${existing?.optString("issueKey")} first.")
        val intent = pending ?: JSONObject().put("deviceId", store.deviceId).put("issueKey", issueKey).put("operationId", UUID.randomUUID().toString())
        check(intent.getString("issueKey") == issueKey) { "Resolve the pending Start trip first." }
        store.set("startIntent", intent.toString())
        var sent = false
        try {
            intent.put("reading", reading); sent = true
            val result = api.checked("POST", "/api/mobile/trip/start", intent)
            saveResult(result); store.set("startIntent", null); store.set("endIntent", null); lastError = ""
            if (localTrip()?.optString("phase") != "active") stopService()
            service?.showStatus(); return result
        } catch (error: Exception) {
            if ((!sent && pending == null) || (error is ApiFailure && (TripRecovery.definitiveRefusal(error.status, error.code, error.retryable) || error.code in setOf("ACTIVE_TRIP", "DEVICE_MISMATCH")))) store.set("startIntent", null)
            stopService(); throw error
        }
    }
    fun end(reading: JSONObject): JSONObject {
        val trip = localTrip() ?: throw Exception("No trip is active.")
        val operation = store.get("endIntent") ?: UUID.randomUUID().toString().also { store.set("endIntent", it) }
        val previousPhase = trip.optString("phase")
        trip.put("phase", "ending"); saveTrip(trip); service?.showStatus()
        try {
            val result = api.checked("POST", "/api/mobile/trip/end", body(trip).put("operationId", operation).put("reading", reading))
            saveResult(result); store.set("endIntent", null); store.set("interruption", null); stopService(); lastError = ""
            return result
        } catch (error: Exception) {
            if (error is ApiFailure && TripRecovery.definitiveRefusal(error.status, error.code, error.retryable)) {
                store.set("endIntent", null); trip.put("phase", if (previousPhase == "ending") "interrupted" else previousPhase); saveTrip(trip)
            }
            throw error
        }
    }
    fun interruptLocally(): JSONObject {
        val trip = localTrip()
        if (trip != null && trip.optBoolean("owned", true) && trip.optString("phase") in listOf("active", "starting", "ending", "interrupted")) {
            trip.put("phase", "interrupted"); saveTrip(trip); store.set("interruption", trip.getString("id"))
        }
        stopService(); return snapshot()
    }
    private fun syncInterruption() {
        val id = store.get("interruption") ?: return
        val result = api.checked("POST", "/api/mobile/trip/interrupt", JSONObject().put("tripId", id).put("deviceId", store.deviceId))
        if (localTrip()?.optString("id") == id) saveResult(result)
        store.set("interruption", null)
    }
    fun interrupt(): JSONObject {
        interruptLocally()
        try { syncInterruption() } catch (error: Exception) { lastError = "Sharing stopped on this phone. Jira will be updated when connected." }
        return snapshot()
    }
    fun status(reconcile: Boolean = false): JSONObject {
        if (!reconcile) return snapshot()
        val before = localTrip()
        if (!serviceGate.isActiveOrStarting() && before?.optBoolean("owned", true) == true && before.optString("phase") in listOf("active", "ending")) interruptLocally()
        try {
            syncInterruption()
            val result = api.checked("GET", "/api/mobile/trip")
            saveResult(result)
            val trip = localTrip()
            if (trip != null && !result.optBoolean("owned")) stopService()
            if (trip != null && result.optBoolean("owned")) {
                val pendingId = store.get("startIntent")?.let { runCatching { JSONObject(it).optString("operationId") }.getOrNull() }?.takeIf { it.isNotEmpty() }
                val phase = trip.optString("phase")
                val terminal = phase in listOf("ended", "abandoned", "rejected")
                val sameOperation = pendingId != null && trip.optString("startOperation") == pendingId
                if (TripRecovery.clearStartIntent(phase, trip.optJSONObject("startCapture") != null, sameOperation)) {
                    store.set("startIntent", null)
                }
                if (terminal) { store.set("endIntent", null); stopService() }
                else if (!serviceGate.isActiveOrStarting() && phase in listOf("active", "ending")) { interruptLocally(); syncInterruption() }
            }
        } catch (error: Exception) { lastError = error.message ?: "Cannot confirm Jira's trip state. Showing this phone's saved state." }
        return snapshot()
    }
    fun resume(reading: JSONObject): JSONObject {
        val trip = localTrip() ?: throw Exception("No interrupted trip to resume.")
        check(trip.optString("phase") == "interrupted" && store.get("endIntent") == null && store.get("startIntent") == null) { "Resolve pending Start/End trip first." }
        // MainActivity has just prepared the foreground service. Reconcile
        // the server interruption without stopping that newly started service.
        syncInterruption()
        store.set("interruption", trip.getString("id"))
        val result = api.checked("POST", "/api/mobile/trip/resume", body(trip).put("reading", reading))
        saveResult(result); store.set("interruption", null); lastError = ""; return result
    }
    fun abandon(tripId: String): JSONObject {
        if (localTrip()?.optString("id") == tripId && localTrip()?.optBoolean("owned", true) == true) interruptLocally()
        val result = api.checked("POST", "/api/mobile/trip/abandon", JSONObject().put("tripId", tripId).put("deviceId", store.deviceId))
        saveResult(result)
        listOf("startIntent", "endIntent", "interruption").forEach { store.set(it, null) }
        stopService(); return result
    }
    fun signOut(): JSONObject {
        check(!TripRecovery.blocksLeaving(visibleTrip()?.optString("phase"))) { "End your trip before signing out." }
        syncInterruption(); api.checked("POST", "/api/day/end", JSONObject()); api.checked("POST", "/api/signout", JSONObject())
        stopService(); store.set("session", null); saveTrip(null); store.set("sequence", null); queue.clear()
        return JSONObject().put("signedOut", true)
    }
    fun acceptSession(token: String) {
        check(!TripRecovery.blocksLeaving(visibleTrip()?.optString("phase"))) { "End your trip before changing sign-in." }
        val previous = store.get("session"); store.set("session", token)
        try {
            val account = api.checked("GET", "/api/me").getString("accountId")
            if (store.get("account") != account) {
                stopService(); queue.clear(); saveTrip(null)
                listOf("sequence", "startIntent", "endIntent", "interruption", "jobsVersion", "historyWarning").forEach { store.set(it, null) }
            }
            store.set("account", account)
        } catch (error: Exception) { store.set("session", previous); throw error }
    }
    fun startService() {
        serviceGate.requestStart()
        try {
            context.startForegroundService(Intent(context, TripService::class.java))
        } catch (error: Exception) {
            serviceGate.cancelStart()
            throw error
        }
    }
    internal fun onServiceStarted(started: TripService): Boolean {
        service = started
        return serviceGate.markStarted()
    }
    internal fun isStoppingService(): Boolean = serviceGate.isStopping()
    internal fun onServiceDestroyed(destroyed: TripService): Boolean {
        val current = service === destroyed
        if (current) {
            service = null
            serviceGate.markDestroyed()
        }
        return current
    }
    fun stopService() {
        when (serviceGate.requestStop()) {
            ForegroundServiceGate.StopAction.STOP_NOW -> {
                service?.expectedStop = true
                context.stopService(Intent(context, TripService::class.java))
            }
            ForegroundServiceGate.StopAction.DEFER,
            ForegroundServiceGate.StopAction.NOOP -> Unit
        }
    }
    companion object {
        @Volatile private var instance: NativeController? = null
        fun get(context: Context): NativeController = instance ?: synchronized(this) { instance ?: NativeController(context.applicationContext).also { instance = it } }
    }
}
