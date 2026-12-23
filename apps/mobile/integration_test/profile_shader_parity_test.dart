import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:doro_cam/features/camera/presentation/preview.dart';
import 'package:doro_cam/profiles/builtin_profiles.dart';
import 'package:doro_cam/profiles/fixtures.dart';
import 'package:doro_cam/profiles/image_profile.dart';
import 'package:doro_cam/profiles/lut.dart';
import 'package:doro_cam/profiles/renderer.dart';
import 'package:doro_cam/profiles/shader_params.dart';
import 'package:flutter/painting.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

/// Spike S2 / PRF-009 on a real GPU path: renders the fixture set and a colour grid through
/// `assets/shaders/profile.frag` on the device (Android Emulator, iOS Simulator) and compares the pixels
/// with the CPU reference renderer's exact pipeline. Grain and vignette are excluded, as the spec says.
/// Each result is printed as one `S2_PARITY {json}` line for docs/research/spikes.md.
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  Future<ui.Image> imageFrom(Uint8List rgba, int width, int height) {
    final completer = Completer<ui.Image>();
    ui.decodeImageFromPixels(rgba, width, height, ui.PixelFormat.rgba8888, completer.complete);
    return completer.future;
  }

  /// Every colour of a 9×9×9 grid in one image, so parity covers the whole cube, not only the scenes.
  ImageBuffer colourGrid() {
    const n = 9;
    const width = 27;
    const height = 27;
    final image = ImageBuffer(width, height);
    for (var i = 0; i < n * n * n; i++) {
      final o = i * 4;
      image.rgba[o] = ((i % n) * 255 / (n - 1)).round();
      image.rgba[o + 1] = (((i ~/ n) % n) * 255 / (n - 1)).round();
      image.rgba[o + 2] = ((i ~/ (n * n)) * 255 / (n - 1)).round();
      image.rgba[o + 3] = 255;
    }
    return image;
  }

  Future<ImageBuffer> renderOnGpu(ui.FragmentProgram program, ImageProfile profile, ImageBuffer source, ui.Image lut, FilterQuality lutFilter) async {
    final shader = program.fragmentShader();
    final floats = ProfileShaderParams.from(profile, width: source.width.toDouble(), height: source.height.toDouble(), effects: false).floats;
    for (var i = 0; i < floats.length; i++) {
      shader.setFloat(i, floats[i]);
    }
    final image = await imageFrom(source.rgba, source.width, source.height);
    shader.setImageSampler(0, image);
    shader.setImageSampler(1, lut, filterQuality: lutFilter);
    final recorder = ui.PictureRecorder();
    ui.Canvas(recorder).drawRect(ui.Rect.fromLTWH(0, 0, source.width.toDouble(), source.height.toDouble()), ui.Paint()..shader = shader);
    final rendered = await recorder.endRecording().toImage(source.width, source.height);
    final bytes = (await rendered.toByteData(format: ui.ImageByteFormat.rawRgba))!;
    image.dispose();
    rendered.dispose();
    shader.dispose();
    return ImageBuffer(source.width, source.height, bytes.buffer.asUint8List(bytes.offsetInBytes, bytes.lengthInBytes));
  }

  testWidgets('[PRF-001][PRF-009] the GPU profile shader, sampled as the preview samples it, matches the reference renderer (mean ΔE2000 ≤ 2, p95 ≤ 4)', (tester) async {
    final failures = <String>[];
    await tester.runAsync(() async {
      final program = await ui.FragmentProgram.fromAsset(profileShaderAsset);
      final images = {...Fixtures.standardSet(), 'colour-grid-9': colourGrid()};
      const renderer = ProfileRenderer();
      for (final profile in BuiltInProfiles.all) {
        final lut = compileProfile(profile);
        final texture = TiledLutTexture.forLut(lut);
        final lutImage = await imageFrom(texture.pixels, texture.width, texture.height);
        for (final entry in images.entries) {
          final exact = renderer.render(entry.value, profile, colorPath: ColorPath.exact, applyEffects: false);
          // The app's setting must pass; FilterQuality.none (setImageSampler's default) is measured for the record.
          for (final filter in {FilterQuality.none, previewLutFilterQuality}) {
            final gpu = await renderOnGpu(program, profile, entry.value, lutImage, filter);
            final parity = measureParity(exact, gpu);
            final row = {'profile': profile.id, 'image': entry.key, 'lutFilter': filter.name, 'mean': parity.mean, 'p95': parity.p95, 'max': parity.max, 'passes': parity.passes()};
            // ignore: avoid_print
            print('S2_PARITY ${jsonEncode(row)}');
            if (filter == previewLutFilterQuality && !parity.passes()) {
              failures.add('${profile.id}/${entry.key}: $parity');
            }
          }
        }
        lutImage.dispose();
      }
    });
    expect(failures, isEmpty);
  });
}
