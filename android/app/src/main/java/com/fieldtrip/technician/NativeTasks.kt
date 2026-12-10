package com.fieldtrip.technician

import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Only owner writes trip/session/queue state. Blocking reads, writes and
 * one-shot GPS have separate bounded lanes; results recheck intent on owner. */
class NativeTasks(readThreads: Int = 3, readQueue: Int = 8, writeThreads: Int = 2, writeQueue: Int = 8) {
    val owner: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()
    val reads = bounded(readThreads, readQueue)
    val writes = bounded(writeThreads, writeQueue)
    val fixes = bounded(2, 4)

    fun <T> submit(lane: ThreadPoolExecutor, guard: () -> Unit, task: () -> T, complete: (Result<T>) -> Unit) {
        val submitted = System.nanoTime()
        try {
            lane.execute {
                val result = runCatching {
                    check((System.nanoTime() - submitted) / 1000000 < 10000) { "The request waited too long. Try again." }
                    guard(); task()
                }
                owner.execute {
                    // Validate even errors: an old 401 must never clear a newer session.
                    complete(runCatching { guard(); result.getOrThrow() })
                }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            owner.execute { complete(Result.failure(IllegalStateException("Too many requests are waiting. Try again shortly."))) }
        }
    }
    companion object {
        fun bounded(threads: Int, queue: Int) = ThreadPoolExecutor(threads, threads, 30, TimeUnit.SECONDS, ArrayBlockingQueue(queue), ThreadPoolExecutor.AbortPolicy()).apply { allowCoreThreadTimeOut(true) }
    }
}
