package com.fieldtrip.technician

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject

/** Durable, trip-scoped points; acknowledgements remove only sent rows. */
class PointQueue(context: Context, private val clock: () -> Long = System::currentTimeMillis) : SQLiteOpenHelper(context, "trip-points.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) { db.execSQL("CREATE TABLE points (trip TEXT NOT NULL, seq INTEGER NOT NULL, time INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(trip,seq))") }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) { error("Unsupported queue version") }
    fun append(trip: String, point: JSONObject): Boolean {
        val db = writableDatabase
        db.insertOrThrow("points", null, ContentValues().apply { put("trip", trip); put("seq", point.getLong("sequence")); put("time", runCatching { java.time.Instant.parse(point.optString("recordedAt")).toEpochMilli() }.getOrDefault(clock())); put("data", point.toString()) })
        var lost = prune() > 0
        db.rawQuery("SELECT COUNT(*) FROM points", null).use { cursor ->
            cursor.moveToFirst(); val excess = cursor.getInt(0) - 10000
            if (excess > 0) { db.execSQL("DELETE FROM points WHERE rowid IN (SELECT rowid FROM points ORDER BY time ASC LIMIT ?)", arrayOf(excess)); lost = true }
        }
        return lost
    }
    fun batch(trip: String): JSONArray = JSONArray().apply {
        readableDatabase.rawQuery("SELECT data FROM points WHERE trip = ? ORDER BY seq ASC LIMIT 60", arrayOf(trip)).use { cursor -> while (cursor.moveToNext()) put(JSONObject(cursor.getString(0))) }
    }
    fun acknowledge(trip: String, sequence: Long) { writableDatabase.delete("points", "trip = ? AND seq <= ?", arrayOf(trip, sequence.toString())) }
    fun clear() { writableDatabase.delete("points", null, null) }
    fun prune(): Int = writableDatabase.delete("points", "time < ?", arrayOf((clock() - 86400000).toString()))
    fun firstTrip(): String? = readableDatabase.rawQuery("SELECT trip FROM points ORDER BY time ASC LIMIT 1", null).use { if (it.moveToFirst()) it.getString(0) else null }
}
