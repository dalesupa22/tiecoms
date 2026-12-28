package com.tiecoms.app.core

import org.junit.Assert.*
import org.junit.Test

class ReadProgressTest {
    private fun messages(range: IntRange) = range.map { MessageDTO(id = "m$it", seq = it.toLong(), authorId = "other") }

    @Test fun `jumping to the end or a mention never reads the skipped middle`() {
        val progress = ReadProgress(); val loaded = messages(1..300)
        assertEquals(0L, progress.observe(0, 0, loaded, (280L..300L).toSet(), "me", emptySet()))
        assertEquals(3L, progress.observe(0, 0, loaded, setOf(1, 2, 3), "me", emptySet()))
        assertEquals(3L, progress.observe(3, 0, loaded, setOf(90, 91), "me", emptySet()))
        assertEquals(300L, progress.observe(3, 0, loaded, (4L..279L).toSet(), "me", emptySet()))
    }

    @Test fun `unloaded pages are a gap even with the last page visible`() {
        val progress = ReadProgress()
        assertEquals(2L, progress.observe(2, 0, messages(151..200), (151L..200L).toSet(), "me", emptySet()))
        assertEquals(2L, progress.observe(2, 0, messages(3..200), emptySet(), "me", emptySet()))
    }

    @Test fun `acknowledgement and a newer arrival retain the unseen message`() {
        val progress = ReadProgress()
        assertEquals(5L, progress.observe(2, 0, messages(1..5), setOf(3, 4, 5), "me", emptySet()))
        // A failed POST leaves cursor2; the same candidate can be retried.
        assertEquals(5L, progress.observe(2, 0, messages(1..6), emptySet(), "me", emptySet()))
        assertEquals(5L, progress.observe(5, 0, messages(1..6), emptySet(), "me", emptySet()))
    }

    @Test fun `membership history and own or blocked content do not create false gaps`() {
        val loaded = messages(10..14).map { if (it.seq == 12L) it.copy(authorId = "me") else if (it.seq == 13L) it.copy(authorId = "blocked") else it }
        assertEquals(14L, ReadProgress().observe(0, 10, loaded, setOf(11, 14), "me", setOf("blocked")))
    }

    @Test fun `a terminal page cannot silently skip the unread boundary`() {
        assertEquals(ChatNav.Position.Incomplete, ChatNav.position(messages(50..100), 10, 90, "me", 100))
        assertEquals(ChatNav.Position.Incomplete, ChatNav.position(messages(11..12).map { it.copy(authorId = "me") } + messages(50..100), 10, 90, "me", 100))
        assertEquals(ChatNav.Position.Ready(null), ChatNav.position(messages(11..14).map { it.copy(authorId = "me") }, 10, 4, "me", 14))
        assertEquals(ChatNav.Position.Ready(11), ChatNav.position(messages(11..100), 10, 90, "me", 100))
    }

    @Test fun `continuous scroll keeps each row dwell and does not count a fling`() {
        val dwell = ReadDwell()
        val progress = ReadProgress()
        val loaded = messages(1..30)
        var cursor = 0L
        // A row enters or exits every 100 ms, so a single 350 ms debounce would never fire.
        for (step in 0L..12L) {
            val visible = (maxOf(1L, step - 5)..step + 1).toSet()
            val ready = dwell.update(visible, step * 100)
            cursor = progress.observe(cursor, 0, loaded, ready, "me", emptySet())
        }
        assertEquals(9L, cursor)
        assertTrue(dwell.update(setOf(25, 26), 1300).isEmpty())
        assertEquals(350L, dwell.nextDelay(1300))
        assertTrue(dwell.update(setOf(29, 30), 1400).isEmpty())
        assertEquals(setOf(29L, 30L), dwell.update(setOf(29, 30), 1750))
        assertNull(dwell.nextDelay(1750))
        assertTrue("returning to a row starts a new dwell", dwell.update(setOf(25), 1800).isEmpty())
    }

    @Test fun `thread chip and tombstone are transparent but a real intervening card must be read`() {
        val marker = """{"k":"derived.from"}"""
        val loaded = messages(1..5).map {
            when (it.seq) {
                1L -> it.copy(kind = "system", body = marker)
                2L -> it.copy(deletedAt = "2026-10-01T10:00:00Z")
                3L -> it.copy(kind = "system", body = """{"k":"issue.created"}""")
                4L -> it.copy(kind = "text", body = marker)
                else -> it
            }
        }
        val progress = ReadProgress()
        assertEquals(ChatNav.Position.Ready(3), ChatNav.position(loaded, 0, 5, "me", 5))
        assertEquals(2L, progress.observe(0, 0, loaded, setOf(5), "me", emptySet()))
        assertEquals(3L, progress.observe(2, 0, loaded, setOf(3), "me", emptySet()))
        progress.reset()
        assertEquals(4L, progress.observe(3, 0, loaded, setOf(4), "me", emptySet()))
    }

    @Test fun `a viewport near the end never scans all 100000 messages`() {
        var accesses = 0
        val history = object : AbstractList<MessageDTO>() {
            override val size = 100_000
            override fun get(index: Int): MessageDTO {
                accesses++
                return MessageDTO(id = "m$index", seq = index + 1L, authorId = "other")
            }
        }
        val through = ReadProgress().observe(99_990, 0, history, (99_991L..100_000L).toSet(), "me", emptySet())
        assertEquals(100_000L, through)
        assertTrue("history accesses: $accesses", accesses < 250)
    }
}
