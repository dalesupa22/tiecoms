package com.tiecoms.app

import com.tiecoms.app.core.ChatNav
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** CH130: las flechas de «sin leer» siempre llevan a algún lado. */
class UnreadStepTest {
    @Test fun stepsOneByOneEvenWithTallMessages() {
        assertEquals(7L, ChatNav.unreadStep(listOf(6, 7, 8), 6, emptySet(), true))
        assertEquals(6L, ChatNav.unreadStep(listOf(6, 7, 8), 7, setOf(7, 8), false))
    }
    @Test fun walkingBackFromTheEndLeavesTheScreen() {
        assertEquals(5L, ChatNav.unreadStep((1L..9L).toList(), 9, setOf(5, 6, 7, 8, 9), false))
    }
    @Test fun noArrowIsEverDead() {
        assertEquals(8L, ChatNav.unreadStep(listOf(6, 7, 8), 6, setOf(6), false))
        assertEquals(6L, ChatNav.unreadStep(listOf(6, 7, 8), 8, setOf(8), true, atEnd = true))
    }
    @Test fun afterScrollingWhatIsOnScreenWins() {
        assertEquals(21L, ChatNav.unreadStep(listOf(6, 20, 21), null, setOf(20), true))
        assertNull(ChatNav.unreadStep(listOf(6, 7), 7, setOf(7), true))
    }
}
