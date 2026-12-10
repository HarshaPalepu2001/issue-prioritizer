package com.fieldtrip.technician

/** Coordinates foreground-service start/stop across threads so stopService() is
 * never sent to ActivityManager before Service.onCreate() calls startForeground(). */
internal class ForegroundServiceGate {
    enum class StopAction { NOOP, DEFER, STOP_NOW }

    private var active = false
    private var starting = false
    private var stopping = false
    private var stopWhenStarted = false

    @Synchronized fun requestStart(): Boolean {
        stopWhenStarted = false
        stopping = false
        if (!active) starting = true
        return true
    }

    @Synchronized fun cancelStart() {
        starting = false
        stopWhenStarted = false
    }

    @Synchronized fun markStarted(): Boolean {
        starting = false
        active = true
        val shouldStop = stopWhenStarted
        stopWhenStarted = false
        if (shouldStop) stopping = true
        return shouldStop
    }

    @Synchronized fun requestStop(): StopAction {
        if (active) {
            stopWhenStarted = false
            stopping = true
            return StopAction.STOP_NOW
        }
        if (starting) {
            stopWhenStarted = true
            return StopAction.DEFER
        }
        return StopAction.NOOP
    }

    @Synchronized fun markDestroyed(): Boolean {
        val wasActive = active
        active = false
        stopping = false
        return wasActive
    }

    @Synchronized fun isActiveOrStarting(): Boolean = active || starting
    @Synchronized fun isStopping(): Boolean = stopping
}
