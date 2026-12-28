package com.dorocam.doro_camera

import kotlin.test.assertEquals
import kotlin.test.Test

internal class SyntheticFrameClockTest {
    // [MOT-009]
    @Test
    fun `a frame is stamped with the time it shows, not the time it was posted`() {
        val clock = SyntheticFrameClock()
        clock.drawing(1_000)
        clock.drawing(34_000)
        // The encoder surface stamps a frame when it is posted: after drawing, before the next frame starts.
        assertEquals(1_000, clock.contentTimeUs(9_000))
        assertEquals(34_000, clock.contentTimeUs(34_000))
        assertEquals(34_000, clock.contentTimeUs(61_000))
    }

    // [MOT-009]
    @Test
    fun `frames the encoder delivers late or skips still get their own time`() {
        val clock = SyntheticFrameClock()
        for (i in 0L until 5L) clock.drawing(i * 33_000)
        assertEquals(33_000, clock.contentTimeUs(39_000))
        assertEquals(132_000, clock.contentTimeUs(140_000))
        assertEquals(66_000, clock.contentTimeUs(70_000))
    }

    // [MOT-009]
    @Test
    fun `a stamp older than every remembered frame is kept as it is`() {
        val clock = SyntheticFrameClock(capacity = 2)
        assertEquals(500, clock.contentTimeUs(500))
        clock.drawing(1_000)
        clock.drawing(2_000)
        clock.drawing(3_000)
        assertEquals(1_500, clock.contentTimeUs(1_500))
        assertEquals(2_000, clock.contentTimeUs(2_500))
    }
}
