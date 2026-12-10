package com.fieldtrip.technician

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.LocationListener
import android.os.IBinder

/** Started only by the visible trip action. NOT_STICKY deliberately avoids
 * silently restarting collection after an explicit user/OS stop. */
class TripService : Service() {
    private lateinit var controller: NativeController
    private var listener: LocationListener? = null
    private var skippedListenOnCreate = false
    @Volatile var expectedStop = false
    override fun onCreate() {
        super.onCreate()
        controller = NativeController.get(this)
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel("trip", "Trip location sharing", NotificationManager.IMPORTANCE_LOW))
        startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        if (controller.onServiceStarted(this)) {
            skippedListenOnCreate = true
            expectedStop = true
            stopSelf()
            return
        }
        expectedStop = false
        attachLocationListener()
    }
    private fun attachLocationListener() {
        if (listener != null) return
        try { listener = controller.locations.listen { controller.acceptLocation(it) } }
        catch (error: Exception) { controller.lastError = error.message ?: "Location permission is unavailable."; controller.worker.execute { controller.interrupt() } }
    }
    private fun notification(): Notification {
        val trip = controller.localTrip()
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, "trip").setSmallIcon(com.fieldtrip.technician.R.drawable.ic_trip)
            .setContentTitle(if (trip == null) "Preparing trip" else if (trip.optString("phase") == "active" && controller.store.get("interruption") == null) "Sharing location · ${trip.optString("issueKey")}" else "Trip needs attention · ${trip.optString("issueKey")}")
            .setContentText(controller.lastError.ifBlank { "Open Field Trip to end the trip." })
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true).build()
    }
    fun showStatus() { getSystemService(NotificationManager::class.java).notify(1, notification()) }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        if (controller.isStoppingService()) {
            expectedStop = true
            stopSelf(startId)
            return START_NOT_STICKY
        }
        expectedStop = false
        if (skippedListenOnCreate) {
            skippedListenOnCreate = false
            attachLocationListener()
        }
        return START_NOT_STICKY
    }
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onDestroy() {
        listener?.let { controller.locations.stop(it) }
        val currentService = controller.onServiceDestroyed(this)
        val trip = controller.localTrip()
        if (currentService && !expectedStop && trip?.optString("phase") in listOf("active", "ending")) controller.worker.execute { controller.interrupt() }
        super.onDestroy()
    }
}
