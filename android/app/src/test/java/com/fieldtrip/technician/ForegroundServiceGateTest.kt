package com.fieldtrip.technician

import org.junit.Assert.*
import org.junit.Test

class ForegroundServiceGateTest {
    @Test fun stopWhileStartingDefersUntilStartForegroundCompletes() {
        val gate = ForegroundServiceGate()
        assertFalse(gate.isActiveOrStarting())
        assertEquals(ForegroundServiceGate.StopAction.NOOP, gate.requestStop())

        assertTrue(gate.requestStart())
        assertTrue(gate.isActiveOrStarting())
        assertEquals(ForegroundServiceGate.StopAction.DEFER, gate.requestStop())
        assertTrue(gate.isActiveOrStarting())

        assertTrue(gate.markStarted())
        assertTrue(gate.isStopping())
        assertTrue(gate.markDestroyed())
        assertFalse(gate.isActiveOrStarting())
        assertFalse(gate.isStopping())
    }

    @Test fun newStartBeforeOnCreateCancelsDeferredStop() {
        val gate = ForegroundServiceGate()
        assertTrue(gate.requestStart())
        assertEquals(ForegroundServiceGate.StopAction.DEFER, gate.requestStop())
        assertTrue(gate.requestStart())

        assertFalse(gate.markStarted())
        assertFalse(gate.isStopping())
        assertEquals(ForegroundServiceGate.StopAction.STOP_NOW, gate.requestStop())
        assertTrue(gate.isStopping())
    }
}
