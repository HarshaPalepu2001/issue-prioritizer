package com.fieldtrip.technician

import org.junit.Assert.*
import org.junit.Test

class FixPickerTest {
    @Test fun aCoarseNetworkPositionFirstDoesNotEndTheWaitForEndTrip() {
        val picker = FixPicker<String>(50.0)
        assertFalse("±100 m network position must not satisfy a ±50 m End trip", picker.offer("network", 100.0))
        assertEquals("network", picker.best)
        assertTrue("A later ±12 m GPS reading is sent", picker.offer("gps", 12.0))
        assertEquals("gps", picker.best)
    }

    @Test fun startTripAcceptsTheFirstReadingWithinItsOwnLimit() {
        val picker = FixPicker<String>(100.0)
        assertTrue(picker.offer("network", 100.0))
        assertEquals("network", picker.best)
    }

    @Test fun boundaryIsInclusive() {
        assertTrue(FixPicker<String>(50.0).offer("edge", 50.0))
        assertFalse(FixPicker<String>(50.0).offer("just over", 50.01))
    }

    @Test fun keepsTheMostAccurateReadingWhenNoneIsGoodEnough() {
        val picker = FixPicker<String>(50.0)
        picker.offer("a", 120.0)
        picker.offer("b", 80.0)
        picker.offer("c", 95.0)
        assertEquals("b", picker.best)
    }

    @Test fun ignoresUnusableAccuracies() {
        val picker = FixPicker<String>(50.0)
        assertFalse(picker.offer("nan", Double.NaN))
        assertFalse(picker.offer("negative", -1.0))
        assertFalse(picker.offer("infinite", Double.POSITIVE_INFINITY))
        assertFalse(picker.offer("too coarse", FixPicker.MAX_USABLE_M + 1))
        assertNull(picker.best)
        assertFalse(picker.offer("coarse but usable", FixPicker.MAX_USABLE_M))
        assertEquals("coarse but usable", picker.best)
    }
}
