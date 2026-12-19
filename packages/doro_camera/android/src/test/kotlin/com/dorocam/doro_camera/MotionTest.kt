package com.dorocam.doro_camera

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

internal class MotionTest {
    private fun video(ms: Long, key: Boolean = false) = EncodedSample(true, ms * 1000, key, ByteArray(100))
    private fun audio(ms: Long) = EncodedSample(false, ms * 1000, true, ByteArray(10))

    /** 30 fps video with a key frame every second, audio every 23 ms, from 0 to [endMs]. */
    private fun fill(buffer: MotionRingBuffer, endMs: Long) {
        var t = 0L
        while (t <= endMs) {
            buffer.append(video(t, key = (t / 33) % 30 == 0L))
            t += 33
        }
        var a = 0L
        while (a <= endMs) {
            buffer.append(audio(a))
            a += 23
        }
    }

    // [MOT-009] [NFR-012]
    @Test
    fun `the window never holds much more than asked and always starts on a key frame`() {
        val ring = MotionRingBuffer(windowUs = 3_000_000)
        var t = 0L
        while (t <= 20_000) {
            ring.append(video(t, key = (t / 33) % 30 == 0L))
            ring.append(audio(t))
            t += 33
        }
        val snap = assertNotNull(ring.snapshot(20_000_000, 3_000_000))
        assertTrue(snap.video.first().keyFrame)
        assertTrue(snap.preRollUs in 3_000_000..4_100_000, "pre-roll ${snap.preRollUs}")
        assertTrue(ring.bytes < 1_000_000, "memory stays bounded: ${ring.bytes}")
        assertTrue(ring.videoCount < 200)
    }

    // [MOT-002]
    @Test
    fun `a snapshot starts at the newest key frame at or before shutter minus pre-roll`() {
        val ring = MotionRingBuffer(windowUs = 10_000_000)
        fill(ring, 5000)
        // key frames near 990, 1980, ... 33-ms grid: keys at multiples of 1000 only when divisible; use explicit ones
        val snap = assertNotNull(ring.snapshot(shutterUs = 4_000_000, preRollUs = 1_500_000))
        assertTrue(snap.startUs <= 2_500_000)
        assertTrue(snap.video.first().keyFrame)
        assertTrue(snap.video.all { it.ptsUs in snap.startUs..4_000_000 })
        assertTrue(snap.audio.all { it.ptsUs in snap.startUs..4_000_000 })
        assertEquals(4_000_000 - snap.startUs, snap.preRollUs)
        assertTrue(snap.preRollUs >= 1_500_000)
    }

    @Test
    fun `with less history than requested the clip starts at the first key frame`() {
        val ring = MotionRingBuffer(windowUs = 10_000_000)
        fill(ring, 1500)
        val snap = assertNotNull(ring.snapshot(shutterUs = 1_500_000, preRollUs = 3_000_000))
        assertEquals(0L, snap.startUs)
    }

    @Test
    fun `no key frame yet means no snapshot`() {
        val ring = MotionRingBuffer(windowUs = 3_000_000)
        assertNull(ring.snapshot(1_000_000, 500_000))
        ring.append(video(0, key = false))
        assertNull(ring.snapshot(1_000_000, 500_000))
        ring.clear()
        assertEquals(0, ring.videoCount)
        assertEquals(0, ring.audioCount)
        assertEquals(0L, ring.bytes)
    }

    @Test
    fun `samples after the shutter are not part of the pre-roll snapshot`() {
        val ring = MotionRingBuffer(windowUs = 10_000_000)
        fill(ring, 3000)
        val snap = assertNotNull(ring.snapshot(shutterUs = 2_000_000, preRollUs = 500_000))
        assertTrue(snap.video.none { it.ptsUs > 2_000_000 })
    }

    // [MOT-002]
    @Test
    fun `assembling interleaves video and audio by time, rebases nothing yet and reports clip facts`() {
        val snap = MotionSnapshot(
            video = listOf(video(1000, true), video(1033), video(1066)),
            audio = listOf(audio(1010), audio(1040)),
            startUs = 1_000_000,
            preRollUs = 66_000,
        )
        val post = listOf(video(1100), audio(1070), audio(1100))
        val clip = ClipAssembler.assemble(snap, post, shutterUs = 1_066_000)
        assertEquals(listOf(1000L, 1010L, 1033L, 1040L, 1066L, 1070L, 1100L, 1100L).sorted(), clip.samples.map { it.ptsUs / 1000 })
        assertEquals(1_000_000, clip.startUs)
        assertEquals(100_000, clip.durationUs)
        assertEquals(66_000, clip.shutterOffsetUs)
        assertTrue(clip.hasAudio)
        // video precedes audio at equal timestamps
        val equal = clip.samples.filter { it.ptsUs == 1_100_000L }
        assertTrue(equal.first().isVideo && !equal.last().isVideo)
    }

    // [MOT-003]
    @Test
    fun `a muted capture leaves every audio sample out and keeps the video timing`() {
        val snap = MotionSnapshot(
            video = listOf(video(1000, true), video(1033), video(1066)),
            audio = listOf(audio(1010), audio(1040)),
            startUs = 1_000_000,
            preRollUs = 66_000,
        )
        val post = listOf(video(1100), audio(1070), audio(1120))
        val clip = ClipAssembler.assemble(snap, post, shutterUs = 1_066_000, includeAudio = false)
        assertTrue(clip.samples.all { it.isVideo })
        assertEquals(listOf(1000L, 1033L, 1066L, 1100L), clip.samples.map { it.ptsUs / 1000 })
        assertEquals(false, clip.hasAudio)
        assertEquals(100_000, clip.durationUs)
        assertEquals(66_000, clip.shutterOffsetUs)
    }

    @Test
    fun `a clip without audio samples says so`() {
        val snap = MotionSnapshot(listOf(video(0, true), video(33)), emptyList(), 0, 0)
        assertEquals(false, ClipAssembler.assemble(snap, emptyList(), 0).hasAudio)
    }

    // [MOT-002] spike S3: sound right after the shutter was lost
    @Test
    fun `samples delivered after the shutter but before the capture call are part of the post-roll`() {
        val coordinator = MotionCoordinator(windowMs = 3000, nowUs = { 0 })
        var t = 0L
        while (t <= 2000) { // video every 33 ms (key frame each second), audio every 23 ms, up to 2 s
            if (t % 33 == 0L) coordinator.sink(video(t, key = t % 990 == 0L))
            if (t % 23 == 0L) coordinator.sink(audio(t))
            t++
        }
        // The shutter was at 1.9 s, but the capture call only arrives now, at 2.0 s.
        val snap = assertNotNull(coordinator.beginPostRoll(shutterUs = 1_900_000, preRollUs = 1_000_000))
        while (t <= 3400) {
            if (t % 33 == 0L) coordinator.sink(video(t))
            if (t % 23 == 0L) coordinator.sink(audio(t))
            t++
        }
        val post = coordinator.endPostRoll(endUs = 3_400_000)
        val clip = ClipAssembler.assemble(snap, post, 1_900_000)
        val audioMs = clip.samples.filter { !it.isVideo }.map { it.ptsUs / 1000 }
        // evenly spaced across the shutter: no gap and no sample twice
        assertEquals(audioMs.distinct(), audioMs)
        assertTrue(audioMs.zipWithNext().all { (a, b) -> b - a == 23L }, "audio gaps: ${audioMs.zipWithNext().filter { (a, b) -> b - a != 23L }}")
        assertTrue(audioMs.first() <= 1000 && audioMs.last() >= 3380)
        val videoMs = clip.samples.filter { it.isVideo }.map { it.ptsUs / 1000 }
        assertTrue(videoMs.zipWithNext().all { (a, b) -> b - a == 33L }, "video gaps")
    }

    // [MOT-002]
    @Test
    fun `a video frame from before the shutter that arrives late still lands in the clip once`() {
        val coordinator = MotionCoordinator(windowMs = 3000, nowUs = { 0 })
        coordinator.sink(video(0, key = true))
        coordinator.sink(video(33))
        val snap = assertNotNull(coordinator.beginPostRoll(shutterUs = 70_000, preRollUs = 100_000))
        coordinator.sink(video(66)) // encoded before the shutter, delivered after the capture call
        coordinator.sink(video(99))
        coordinator.sink(video(-500)) // older than the clip start: a straggler, ignored
        val clip = ClipAssembler.assemble(snap, coordinator.endPostRoll(200_000), 70_000)
        assertEquals(listOf(0L, 33L, 66L, 99L), clip.samples.map { it.ptsUs / 1000 })
    }

    @Test
    fun `without a buffered key frame nothing is collected`() {
        val coordinator = MotionCoordinator(windowMs = 3000, nowUs = { 0 })
        coordinator.sink(video(0))
        assertNull(coordinator.beginPostRoll(10_000, 100_000))
        coordinator.sink(video(33))
        assertEquals(emptyList(), coordinator.endPostRoll(1_000_000))
    }

    @Test
    fun `samplesAfter returns both tracks strictly after the time`() {
        val ring = MotionRingBuffer(windowUs = 10_000_000)
        fill(ring, 200)
        val after = ring.samplesAfter(100_000)
        assertTrue(after.isNotEmpty() && after.all { it.ptsUs > 100_000 })
        assertTrue(after.any { it.isVideo } && after.any { !it.isVideo })
    }

    @Test
    fun `clock alignment is the identity for realtime sources and learns the smallest offset otherwise`() {
        var now = 0L
        val realtime = ClockAligner(true) { now }
        realtime.observeFrame(5_000_000)
        assertEquals(1234L, realtime.toSharedUs(1234))

        val unknown = ClockAligner(false) { now }
        now = 10_000_000
        unknown.observeFrame(2_000_000_000) // frame time 2_000_000 us -> offset 8_000_000
        assertEquals(10_000_000L, unknown.toSharedUs(2_000_000))
        now = 10_050_000
        unknown.observeFrame(2_030_000_000) // offset 8_020_000: larger (more latency), ignored
        assertEquals(10_000_000L, unknown.toSharedUs(2_000_000))
        now = 10_020_000
        unknown.observeFrame(2_030_000_000) // offset 7_990_000: smaller, wins
        assertEquals(9_990_000L, unknown.toSharedUs(2_000_000))
    }

    // [MOT-009]
    @Test
    fun `the key frame is the video frame nearest the shutter, before or after it`() {
        val snapshot = MotionSnapshot(listOf(video(1000, key = true), video(1037), video(1074)), listOf(audio(1000)), 1_000_000, 110_000)
        val after = ClipAssembler.assemble(snapshot, listOf(audio(1110), video(1111), video(1148)), 1_110_000)
        assertEquals(111_000, after.keyFrameOffsetUs)
        assertEquals(110_000, after.shutterOffsetUs)
        val before = ClipAssembler.assemble(snapshot, listOf(video(1111)), 1_080_000)
        assertEquals(74_000, before.keyFrameOffsetUs)
    }

    // [MOT-009]
    @Test
    fun `without a frame after the shutter the last one is the key frame`() {
        val snapshot = MotionSnapshot(listOf(video(1000, key = true), video(1037)), emptyList(), 1_000_000, 60_000)
        assertEquals(37_000, ClipAssembler.assemble(snapshot, emptyList(), 1_060_000).keyFrameOffsetUs)
    }
}

internal class AacEncoderDelayTest {
    // [MOT-009]
    @Test
    fun `the delay an encoder declares wins`() {
        assertEquals(1600, AacEncoderDelay.frames("c2.android.aac.encoder", 1600))
        assertEquals(1024, AacEncoderDelay.frames("c2.vendor.aac.encoder", 1024))
    }

    // [MOT-009]
    @Test
    fun `android's own encoder has a known delay when it declares none`() {
        assertEquals(2048, AacEncoderDelay.frames("c2.android.aac.encoder", null))
        assertEquals(2048, AacEncoderDelay.frames("OMX.google.aac.encoder", 0))
    }

    // [MOT-009]
    @Test
    fun `an unknown encoder that declares nothing is not corrected`() {
        assertEquals(0, AacEncoderDelay.frames("c2.vendor.aac.encoder", null))
    }

    // [MOT-009]
    @Test
    fun `priming samples convert to time at the sample rate`() {
        assertEquals(46_439, AacEncoderDelay.toUs(2048, 44_100))
        assertEquals(0, AacEncoderDelay.toUs(0, 44_100))
    }
}
