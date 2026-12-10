package com.fieldtrip.technician

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class NativeTasksTest {
    @Test fun heldJobsAndGpsCannotBlockTripStateOrPointProcessing() {
        val tasks = NativeTasks()
        val release = CountDownLatch(1)
        val started = CountDownLatch(2)
        val ownerRan = CountDownLatch(1)
        try {
            tasks.submit(tasks.reads, { }, { started.countDown(); release.await(); "jobs" }) { }
            tasks.submit(tasks.fixes, { }, { started.countDown(); release.await(); "fix" }) { }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            tasks.owner.execute { ownerRan.countDown() }
            assertTrue("A blocked request held the trip/point owner", ownerRan.await(1, TimeUnit.SECONDS))
        } finally { release.countDown(); tasks.reads.shutdownNow(); tasks.fixes.shutdownNow(); tasks.owner.shutdownNow() }
    }
    @Test fun oldSession401CannotApplySideEffectsToTheNewAccount() {
        val tasks = NativeTasks()
        val session = AtomicReference("old")
        val release = CountDownLatch(1)
        val started = CountDownLatch(1)
        val done = CountDownLatch(1)
        val delivered = AtomicReference<Result<Int>>()
        try {
            tasks.submit(tasks.reads, { check(session.get() == "old") { "Sign-in changed" } }, {
                started.countDown(); release.await(); 401
            }) { delivered.set(it); if (it.getOrNull() == 401) session.set(null); done.countDown() }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            tasks.owner.submit { session.set("new") }.get(2, TimeUnit.SECONDS)
            release.countDown()
            assertTrue(done.await(2, TimeUnit.SECONDS))
            assertTrue(delivered.get().isFailure)
            assertEquals("new", session.get())
        } finally { release.countDown(); tasks.reads.shutdownNow(); tasks.fixes.shutdownNow(); tasks.owner.shutdownNow() }
    }
    @Test fun queuedReadFromPreviousAccountNeverSendsANewRequest() {
        val tasks = NativeTasks(readThreads = 1, readQueue = 1)
        val session = AtomicReference("old")
        val release = CountDownLatch(1)
        val started = CountDownLatch(1)
        val done = CountDownLatch(1)
        var sent = false
        try {
            tasks.submit(tasks.reads, { }, { started.countDown(); release.await(); 1 }) { }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            tasks.submit(tasks.reads, { check(session.get() == "old") { "Sign-in changed" } }, { sent = true; 2 }) { done.countDown() }
            tasks.owner.submit { session.set("new") }.get(2, TimeUnit.SECONDS)
            release.countDown()
            assertTrue(done.await(2, TimeUnit.SECONDS))
            assertFalse(sent)
        } finally { release.countDown(); tasks.reads.shutdownNow(); tasks.fixes.shutdownNow(); tasks.owner.shutdownNow() }
    }
    @Test fun tripChangedDuringGpsCannotEndTheReplacementTrip() {
        val tasks = NativeTasks()
        val trip = AtomicReference("trip-a")
        val release = CountDownLatch(1)
        val started = CountDownLatch(1)
        val done = CountDownLatch(1)
        val committed = AtomicReference<String>()
        try {
            tasks.submit(tasks.fixes, { check(trip.get() == "trip-a") { "Trip changed" } }, {
                started.countDown(); release.await(); "gps"
            }) { if (it.isSuccess) committed.set(trip.get()); done.countDown() }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            tasks.owner.submit { trip.set("trip-b") }.get(2, TimeUnit.SECONDS)
            release.countDown()
            assertTrue(done.await(2, TimeUnit.SECONDS))
            assertNull(committed.get())
        } finally { release.countDown(); tasks.reads.shutdownNow(); tasks.fixes.shutdownNow(); tasks.owner.shutdownNow() }
    }
    @Test fun saturatedReadLaneRejectsPromptlyWithoutBlockingOwner() {
        val tasks = NativeTasks(readThreads = 1, readQueue = 1)
        val release = CountDownLatch(1)
        val started = CountDownLatch(1)
        val rejected = CountDownLatch(1)
        try {
            tasks.submit(tasks.reads, { }, { started.countDown(); release.await(); 1 }) { }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            tasks.submit(tasks.reads, { }, { 2 }) { }
            tasks.submit(tasks.reads, { }, { 3 }) { if (it.isFailure) rejected.countDown() }
            assertTrue(rejected.await(1, TimeUnit.SECONDS))
            assertEquals(4, tasks.owner.submit<Int> { 4 }.get(1, TimeUnit.SECONDS).toInt())
        } finally { release.countDown(); tasks.reads.shutdownNow(); tasks.fixes.shutdownNow(); tasks.owner.shutdownNow() }
    }
    @Test fun heldPostWritesCannotBlockTripOwnerOrReads() {
        val tasks = NativeTasks()
        val release = CountDownLatch(1)
        val started = CountDownLatch(2)
        val readDone = CountDownLatch(1)
        val ownerRan = CountDownLatch(1)
        try {
            repeat(2) {
                tasks.submit(tasks.writes, { }, { started.countDown(); release.await(); "upload" }) { }
            }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            tasks.owner.execute { ownerRan.countDown() }
            assertTrue("A blocked POST upload held the trip/point owner", ownerRan.await(1, TimeUnit.SECONDS))
            tasks.submit(tasks.reads, { }, { "jobs" }) { if (it.isSuccess) readDone.countDown() }
            assertTrue("A blocked POST upload starved GET reads", readDone.await(1, TimeUnit.SECONDS))
        } finally { release.countDown(); tasks.writes.shutdownNow(); tasks.reads.shutdownNow(); tasks.fixes.shutdownNow(); tasks.owner.shutdownNow() }
    }
    @Test fun oldSession401FromWriteCannotClearNewAccountSession() {
        val tasks = NativeTasks()
        val session = AtomicReference("old")
        val release = CountDownLatch(1)
        val started = CountDownLatch(1)
        val done = CountDownLatch(1)
        val delivered = AtomicReference<Result<Int>>()
        try {
            tasks.submit(tasks.writes, { check(session.get() == "old") { "Sign-in changed" } }, {
                started.countDown(); release.await(); 401
            }) { delivered.set(it); if (it.getOrNull() == 401) session.set(null); done.countDown() }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            tasks.owner.submit { session.set("new") }.get(2, TimeUnit.SECONDS)
            release.countDown()
            assertTrue(done.await(2, TimeUnit.SECONDS))
            assertTrue(delivered.get().isFailure)
            assertEquals("new", session.get())
        } finally { release.countDown(); tasks.writes.shutdownNow(); tasks.reads.shutdownNow(); tasks.fixes.shutdownNow(); tasks.owner.shutdownNow() }
    }
    @Test fun saturatedWriteLaneRejectsPromptlyWithoutBlockingOwner() {
        val tasks = NativeTasks(writeThreads = 1, writeQueue = 1)
        val release = CountDownLatch(1)
        val started = CountDownLatch(1)
        val rejected = CountDownLatch(1)
        try {
            tasks.submit(tasks.writes, { }, { started.countDown(); release.await(); 1 }) { }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            tasks.submit(tasks.writes, { }, { 2 }) { }
            tasks.submit(tasks.writes, { }, { 3 }) { if (it.isFailure) rejected.countDown() }
            assertTrue(rejected.await(1, TimeUnit.SECONDS))
            assertEquals(4, tasks.owner.submit<Int> { 4 }.get(1, TimeUnit.SECONDS).toInt())
        } finally { release.countDown(); tasks.writes.shutdownNow(); tasks.reads.shutdownNow(); tasks.fixes.shutdownNow(); tasks.owner.shutdownNow() }
    }
}
