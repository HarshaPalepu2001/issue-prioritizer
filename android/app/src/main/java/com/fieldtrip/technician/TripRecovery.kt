package com.fieldtrip.technician

/** Shared decisions for collection and retries, independently exercised on JVM. */
object TripRecovery {
    private val TERMINAL_PHASES = setOf("ended", "abandoned", "rejected")

    fun blocksLeaving(phase: String?): Boolean = phase in setOf("active", "starting", "ending", "interrupted")
    fun definitiveRefusal(status: Int, code: String, retryable: Boolean): Boolean = !retryable && status in 400..499 && code in setOf("CAPTURE_REFUSED", "INVALID_REQUEST", "ISSUE_CHANGED")
    fun stopCurrentStream(status: Int, code: String, currentTrip: Boolean): Boolean = currentTrip &&
        (status == 401 || status == 403 || code in setOf("ISSUE_CHANGED", "TRIP_TERMINAL", "DEVICE_MISMATCH"))
    fun collect(phase: String, pendingStop: Boolean): Boolean = phase == "active" && !pendingStop
    fun clearStartIntent(phase: String, hasStartCapture: Boolean, sameOperation: Boolean): Boolean {
        val terminal = phase in TERMINAL_PHASES
        return (!terminal && hasStartCapture) || (terminal && sameOperation)
    }
}
