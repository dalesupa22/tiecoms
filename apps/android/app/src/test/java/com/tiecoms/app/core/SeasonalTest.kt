package com.tiecoms.app.core

import java.time.LocalDate
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** CH102 Intro navideña: temporada 1 dic – 6 ene y una vez al día por dispositivo (como apps/web/src/seasonal.tsx). */
class SeasonalTest {
    @Test fun `limites de la temporada`() {
        assertFalse(Seasonal.isChristmasSeason(LocalDate.of(2026, 11, 30)))
        assertTrue(Seasonal.isChristmasSeason(LocalDate.of(2026, 12, 1)))
        assertTrue(Seasonal.isChristmasSeason(LocalDate.of(2026, 12, 25)))
        assertTrue(Seasonal.isChristmasSeason(LocalDate.of(2026, 12, 31)))
        assertTrue(Seasonal.isChristmasSeason(LocalDate.of(2027, 1, 1)))
        assertTrue(Seasonal.isChristmasSeason(LocalDate.of(2027, 1, 6)))
        assertFalse(Seasonal.isChristmasSeason(LocalDate.of(2027, 1, 7)))
        assertFalse(Seasonal.isChristmasSeason(LocalDate.of(2027, 7, 15)))
    }

    @Test fun `una vez al dia`() {
        val today = LocalDate.of(2026, 12, 2)
        assertTrue(Seasonal.shouldShowIntro(today, null, off = false))
        val seen = Seasonal.seenValue(today)
        assertFalse(Seasonal.shouldShowIntro(today, seen, off = false))
        // Al día siguiente vuelve a salir.
        assertTrue(Seasonal.shouldShowIntro(today.plusDays(1), seen, off = false))
        // Un valor viejo de otro año no la bloquea.
        assertTrue(Seasonal.shouldShowIntro(today, "2025-12-02", off = false))
    }

    @Test fun `fuera de temporada o apagada no sale`() {
        assertFalse(Seasonal.shouldShowIntro(LocalDate.of(2026, 11, 30), null, off = false))
        assertFalse(Seasonal.shouldShowIntro(LocalDate.of(2027, 1, 7), null, off = false))
        assertFalse(Seasonal.shouldShowIntro(LocalDate.of(2026, 12, 24), null, off = true))
        assertTrue(Seasonal.shouldShowIntro(LocalDate.of(2027, 1, 6), "2027-01-05", off = false))
    }
}
