package com.dorocam.doro_camera

import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.os.Build
import android.os.Debug
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.GrantPermissionRule
import java.io.File
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Measurements for spikes S1 and S3 (docs/research/spikes.md). They write evidence files to the test app's
 * external files directory (`spikes/`), which the host pulls with adb and analyzes with the tools in
 * `spikes/` (repo root). They take minutes, so they only run when asked:
 *   ./gradlew :doro_camera:connectedDebugAndroidTest \
 *     -Pandroid.testInstrumentationRunnerArguments.class=com.dorocam.doro_camera.SpikeMeasurementsInstrumentedTest \
 *     -Pandroid.testInstrumentationRunnerArguments.dorocam.spike=true
 */
@RunWith(AndroidJUnit4::class)
class SpikeMeasurementsInstrumentedTest {
    @get:Rule
    val permissions: GrantPermissionRule = GrantPermissionRule.grant(android.Manifest.permission.CAMERA, android.Manifest.permission.RECORD_AUDIO)

    private val rig = Rig()
    private val out: File by lazy {
        File(rig.context.getExternalFilesDir(null), "spikes").also { it.mkdirs() }
    }

    @Before
    fun onlyWhenAsked() {
        assumeTrue("spike measurements run only with -e dorocam.spike true", InstrumentationRegistry.getArguments().getString("dorocam.spike") == "true")
        SyntheticControl.ignoreManualRequests = false
    }

    @After
    fun tearDown() = runBlocking<Unit> {
        rig.service.closeAll()
        rig.cleanup()
    }

    private fun device() = JSONObject()
        .put("manufacturer", Build.MANUFACTURER)
        .put("model", Build.MODEL)
        .put("product", Build.PRODUCT)
        .put("sdk", Build.VERSION.SDK_INT)
        .put("fingerprint", Build.FINGERPRINT)

    // ---------------------------------------------------------------- S1

    /** Every CameraCharacteristics key of every camera and physical camera, as JSON-friendly values. */
    // [CAM-004] [CAM-006]
    @Test
    fun s1DumpsAllCameraCharacteristics() {
        val manager = rig.context.getSystemService(android.content.Context.CAMERA_SERVICE) as CameraManager
        val cameras = JSONArray()
        val seen = mutableSetOf<String>()
        fun dump(id: String, parent: String?) {
            if (!seen.add(id)) return
            val c = manager.getCameraCharacteristics(id)
            val keys = JSONObject()
            for (key in c.keys.sortedBy { it.name }) keys.put(key.name, jsonValue(c.get(key)))
            cameras.put(JSONObject().put("id", id).put("physicalOf", parent ?: JSONObject.NULL).put("keys", keys))
            if (Build.VERSION.SDK_INT >= 28) for (physical in c.physicalCameraIds) dump(physical, id)
        }
        manager.cameraIdList.forEach { dump(it, null) }
        assertTrue("the emulator must expose at least one camera", cameras.length() > 0)
        File(out, "s1-characteristics.json").writeText(JSONObject().put("device", device()).put("cameras", cameras).toString(2))
        Log.i("DoroSpike", "S1 characteristics: ${cameras.length()} camera(s) -> ${out.path}/s1-characteristics.json")
    }

    /** Requested vs applied for 5 values per manual control, on every hardware camera that reports it. */
    // [CAM-010] [CAM-011] [CAM-012] [CAM-021] [CAM-031] [CAM-008] [CAM-050]
    @Test
    fun s1SweepsManualControlsAndRecordsAppliedValues() = runBlocking<Unit> {
        val rows = JSONArray()
        val cameras = rig.hardwareCameras()
        assumeTrue("no hardware camera", cameras.isNotEmpty())
        for (camera in cameras) {
            val caps = rig.service.capabilities(camera.id)
            val info = rig.service.openSession(SessionConfigMessage(cameraId = camera.id, photoFormat = PhotoFormatMessage.JPEG, live = false, audio = false))
            rig.textures.last().waitForFrames(5)
            var n = 0
            suspend fun measure(control: String, requested: Double, settings: ResolvedCaptureSettingsMessage, read: (AppliedSettingsMessage) -> Double?) {
                val preview = rig.service.applySettings(info.sessionId, settings)
                val captured = rig.service.capture(info.sessionId, rig.request("s1-${camera.id}-${n++}")).applied
                rows.put(
                    JSONObject()
                        .put("camera", camera.id)
                        .put("facing", camera.facing.name)
                        .put("control", control)
                        .put("requested", requested)
                        .put("appliedPreview", read(preview) ?: JSONObject.NULL)
                        .put("appliedCapture", read(captured) ?: JSONObject.NULL)
                        .put("mismatches", JSONArray(captured.mismatches))
                        .put("whiteBalanceGains", captured.whiteBalanceGains?.let { JSONArray(it) } ?: JSONObject.NULL),
                )
            }
            fun base(focus: FocusModeMessage = FocusModeMessage.CONTINUOUS) =
                ResolvedCaptureSettingsMessage(aeLock = false, focusMode = focus, afLock = false, zoomRatio = 1.0, flash = FlashModeMessage.OFF, torch = false)
            fun spread(min: Double, max: Double) = (0 until 5).map { min + (max - min) * it / 4.0 }

            val iso = caps.iso
            val shutter = caps.exposureTimeNs
            if (iso != null && shutter != null) {
                val fixedShutter = minOf(shutter.max, maxOf(shutter.min, 16_666_667L))
                val fixedIso = minOf(iso.max, maxOf(iso.min, 100L))
                for (v in spread(iso.min.toDouble(), iso.max.toDouble())) {
                    measure("iso", v.toLong().toDouble(), base().copy(iso = v.toLong(), exposureTimeNs = fixedShutter)) { it.iso?.toDouble() }
                }
                // 1/8000 s .. 1/4 s, or the reported range if narrower, spread logarithmically
                val lo = maxOf(shutter.min, 125_000L).toDouble()
                val hi = minOf(shutter.max, 250_000_000L).toDouble()
                for (k in 0 until 5) {
                    val v = (lo * Math.pow(hi / lo, k / 4.0)).toLong()
                    measure("exposureTimeNs", v.toDouble(), base().copy(iso = fixedIso, exposureTimeNs = v)) { it.exposureTimeNs?.toDouble() }
                }
            }
            caps.exposureBias?.let { bias ->
                for (v in spread(bias.range.min, bias.range.max)) {
                    val snapped = Math.round(v / bias.step) * bias.step
                    measure("exposureBiasEv", snapped, base().copy(exposureBiasEv = snapped)) { it.exposureBiasEv }
                }
            }
            caps.focus.manual?.let { manual ->
                for (v in spread(0.0, manual.minFocusDistanceDiopters)) {
                    measure("focusDistanceDiopters", v, base(FocusModeMessage.MANUAL).copy(focusDistanceDiopters = v)) { it.focusDistanceDiopters }
                }
            }
            caps.whiteBalance.kelvin?.let { range ->
                for (v in listOf(2500L, 3200L, 4500L, 5500L, 6500L).map { it.coerceIn(range.min, range.max) }) {
                    measure("kelvin", v.toDouble(), base().copy(kelvin = v)) { it.estimatedKelvin?.toDouble() }
                }
            }
            if (caps.zoom.max > caps.zoom.min) {
                for (v in spread(caps.zoom.min, caps.zoom.max)) measure("zoomRatio", v, base().copy(zoomRatio = v)) { it.zoomRatio }
            }
            rig.service.closeSession(info.sessionId)
        }
        File(out, "s1-sweep.json").writeText(JSONObject().put("device", device()).put("rows", rows).toString(2))
        Log.i("DoroSpike", "S1 sweep: ${rows.length()} measurements -> ${out.path}/s1-sweep.json")
    }

    private fun jsonValue(value: Any?): Any = when (value) {
        null -> JSONObject.NULL
        is Boolean, is Int, is Long, is Float, is Double, is String -> value
        is Byte -> value.toInt()
        is IntArray -> JSONArray(value.toList())
        is LongArray -> JSONArray(value.toList())
        is FloatArray -> JSONArray(value.map { it.toDouble() })
        is DoubleArray -> JSONArray(value.toList())
        is BooleanArray -> JSONArray(value.toList())
        is ByteArray -> JSONArray(value.map { it.toInt() })
        is Array<*> -> JSONArray(value.map { jsonValue(it) })
        is android.util.Range<*> -> JSONArray(listOf(jsonValue(value.lower), jsonValue(value.upper)))
        is android.util.Size -> JSONArray(listOf(value.width, value.height))
        is android.util.SizeF -> JSONArray(listOf(value.width.toDouble(), value.height.toDouble()))
        is android.util.Rational -> value.toDouble()
        is android.graphics.Rect -> JSONArray(listOf(value.left, value.top, value.right, value.bottom))
        is android.hardware.camera2.params.StreamConfigurationMap -> JSONObject()
            .put("outputFormats", JSONArray(value.outputFormats.toList()))
            .put("outputSizesByFormat", JSONObject().also { o -> value.outputFormats.forEach { f -> o.put(f.toString(), JSONArray(value.getOutputSizes(f).orEmpty().map { "${it.width}x${it.height}" })) } })
            .put("highSpeedVideoSizes", JSONArray(value.highSpeedVideoSizes.map { "${it.width}x${it.height}" }))
        else -> value.toString()
    }

    // ---------------------------------------------------------------- S3

    /**
     * 20 LIVE captures on the synthetic camera (flash + beep every second), then 100 more captures to look for
     * crashes and memory growth. Clips, stills and a manifest are written for `spikes/s3-motion-sync`.
     */
    // [MOT-002] [MOT-009] [NFR-012]
    @Test
    fun s3RecordsTwentyMotionCapturesAndSoaksThreeHundredMore() = runBlocking<Unit> {
        val dir = File(out, "s3").also { it.deleteRecursively(); it.mkdirs() }
        val info = rig.service.openSession(SessionConfigMessage(cameraId = SyntheticBackend.WIDE, photoFormat = PhotoFormatMessage.JPEG, live = true, audio = true))
        assertTrue("LIVE must start on the synthetic camera", info.liveActive && info.audioActive)
        Thread.sleep(3200) // fill the pre-roll window
        val captures = JSONArray()
        val heapKb = JSONArray()
        fun sampleMemory(label: String) {
            // Collect first, so the sample shows memory still in use, not garbage (including bitmap pixels, which
            // live in native memory) that the next collection would free.
            repeat(2) {
                System.gc()
                System.runFinalization()
            }
            val rt = Runtime.getRuntime()
            heapKb.put(JSONObject().put("at", label).put("javaUsedKb", (rt.totalMemory() - rt.freeMemory()) / 1024).put("nativeAllocatedKb", Debug.getNativeHeapAllocatedSize() / 1024).put("pssKb", Debug.getPss()))
        }
        sampleMemory("start")
        for (i in 0 until 20) {
            val name = "s3-$i"
            val result = rig.service.capture(info.sessionId, rig.request(name, live = true).copy(outputDir = dir.path))
            val motion = result.motion
            assertTrue("capture $i must include motion", result.liveIncluded && motion != null)
            captures.put(
                JSONObject()
                    .put("name", name)
                    .put("still", File(result.originalPath).name)
                    .put("motion", File(motion!!.path).name)
                    .put("keyFrameTimeMs", motion.keyFrameTimeMs)
                    .put("preRollMs", motion.preRollMs)
                    .put("postRollMs", motion.postRollMs)
                    .put("durationMs", motion.durationMs),
            )
            // the next capture needs a full pre-roll window again
            Thread.sleep(1600)
        }
        sampleMemory("after20")
        var soakFailures = 0
        val nativeKb = mutableMapOf<Int, Long>()
        for (i in 0 until SOAK_CAPTURES) {
            val soak = File(rig.outDir, "soak").also { it.mkdirs() }
            val result = runCatching { rig.service.capture(info.sessionId, rig.request("soak-$i", live = i % 2 == 0).copy(outputDir = soak.path)) }
            if (result.isFailure) {
                soakFailures++
                Log.w("DoroSpike", "soak capture $i failed", result.exceptionOrNull())
            }
            soak.deleteRecursively() // keep storage flat; only crashes and memory matter here
            if (i % 25 == 24) {
                sampleMemory("soak${i + 1}")
                nativeKb[i + 1] = Debug.getNativeHeapAllocatedSize() / 1024
            }
        }
        rig.service.closeSession(info.sessionId)
        val manifest = JSONObject().put("device", device()).put("soakCaptures", SOAK_CAPTURES).put("soakFailures", soakFailures).put("memory", heapKb).put("captures", captures)
        File(dir, "manifest.json").writeText(manifest.toString(2))
        Log.i("DoroSpike", "S3: 20 motion captures and $SOAK_CAPTURES soak captures ($soakFailures failed) -> ${dir.path}")
        assertEquals("no soak capture may fail", 0, soakFailures)
        // SPK-T-009: after the first 100 captures (caches and pools warmed up), native memory must level off.
        val growthKb = nativeKb.getValue(SOAK_CAPTURES) - nativeKb.getValue(100)
        assertTrue("native heap grew $growthKb KB over the last ${SOAK_CAPTURES - 100} captures", growthKb < MAX_LATE_NATIVE_GROWTH_KB)
    }

    private companion object {
        const val SOAK_CAPTURES = 300
        /** About 25 KB per capture; S3's first run grew about 300 KB per capture. */
        const val MAX_LATE_NATIVE_GROWTH_KB = 5 * 1024L
    }
}
