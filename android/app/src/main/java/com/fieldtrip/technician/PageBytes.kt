package com.fieldtrip.technician
import java.io.ByteArrayOutputStream
import java.io.InputStream

/** Bounded HTML read using APIs available on every supported Android version. */
fun readPage(input: InputStream, maxBytes: Int = 3000000, checkDeadline: () -> Unit = {}): ByteArray {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (true) {
        checkDeadline()
        val count = input.read(buffer)
        checkDeadline()
        if (count < 0) break
        require(output.size() + count <= maxBytes) { "The technician page is too large." }
        output.write(buffer, 0, count)
    }
    return output.toByteArray()
}
