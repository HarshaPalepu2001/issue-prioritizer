package com.fieldtrip.technician
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
class PageBytesTest {
    @Test fun pageReaderKeepsTheCompleteTrustedPage() { assertEquals("<html>app</html>", String(readPage(ByteArrayInputStream("<html>app</html>".toByteArray()), 32))) }
    @Test fun oversizedPageIsRefusedBeforeCaching() {
        try { readPage(ByteArrayInputStream(ByteArray(33)), 32); fail("oversized HTML accepted") }
        catch (_: IllegalArgumentException) {}
    }
}
