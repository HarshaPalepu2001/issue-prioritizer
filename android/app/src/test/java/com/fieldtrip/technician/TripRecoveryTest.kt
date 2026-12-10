package com.fieldtrip.technician
import org.junit.Assert.*
import org.junit.Test
class TripRecoveryTest {
    @Test fun everyUnfinishedTripBlocksSessionExitIncludingInterrupted() {
        for (phase in listOf("active", "starting", "ending", "interrupted")) assertTrue(TripRecovery.blocksLeaving(phase))
        for (phase in listOf("ended", "abandoned", "rejected", "")) assertFalse(TripRecovery.blocksLeaving(phase))
        assertFalse(TripRecovery.blocksLeaving(null))
    }
    @Test fun contentionNeverDiscardsAnOperationOrStopsTheCurrentStream() {
        assertFalse(TripRecovery.definitiveRefusal(409, "BUSY", true))
        assertFalse(TripRecovery.stopCurrentStream(409, "BUSY", true))
        assertTrue(TripRecovery.definitiveRefusal(409, "CAPTURE_REFUSED", false))
    }
    @Test fun oldHistoryFailureCannotStopANewerTrip() {
        assertFalse(TripRecovery.stopCurrentStream(403, "DEVICE_MISMATCH", false))
        assertTrue(TripRecovery.stopCurrentStream(409, "ISSUE_CHANGED", true))
    }
    @Test fun collectionRequiresBothActivePhaseAndNoPendingStop() {
        assertTrue(TripRecovery.collect("active", false))
        assertFalse(TripRecovery.collect("active", true))
        assertFalse(TripRecovery.collect("interrupted", false))
        assertFalse(TripRecovery.collect("ending", false))
    }
    @Test fun startIntentRemainsUntilAcceptedOrDefinitivelyRefused() {
        assertFalse(TripRecovery.clearStartIntent("starting", hasStartCapture = false, sameOperation = true))
        assertTrue(TripRecovery.clearStartIntent("active", hasStartCapture = true, sameOperation = true))
        assertTrue(TripRecovery.clearStartIntent("active", hasStartCapture = true, sameOperation = false))
        assertTrue(TripRecovery.clearStartIntent("rejected", hasStartCapture = false, sameOperation = true))
        assertTrue(TripRecovery.clearStartIntent("abandoned", hasStartCapture = false, sameOperation = true))
        assertFalse(TripRecovery.clearStartIntent("ended", hasStartCapture = true, sameOperation = false))
    }
}
