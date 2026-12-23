// Spike S7 measurement tools. [PRF-009]
import 'dart:io';
import 'dart:typed_data';

import 'package:doro_cam/profiles/builtin_profiles.dart';
import 'package:doro_cam/profiles/lut.dart';
import 'package:doro_cam/profiles/renderer.dart';
import 'package:doro_spike_s7/parity.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  late Directory work;
  setUp(() => work = Directory.systemTemp.createTempSync('s7-tools-'));
  tearDown(() => work.deleteSync(recursive: true));

  test('PPM encoding carries the header and the RGB bytes, dropping alpha', () {
    final image = ImageBuffer(2, 1)
      ..rgba.setAll(0, [1, 2, 3, 255, 4, 5, 6, 128]);
    final ppm = encodePpm(image);
    expect(String.fromCharCodes(ppm.sublist(0, 11)), 'P6\n2 1\n255\n');
    expect(ppm.sublist(11), [1, 2, 3, 4, 5, 6]);
  });

  test('RGB24 decoding round-trips and rejects a wrong length', () {
    final image = fromRgb24(Uint8List.fromList([9, 8, 7, 6, 5, 4]), 2, 1);
    expect(image.rgba, [9, 8, 7, 255, 6, 5, 4, 255]);
    expect(() => fromRgb24(Uint8List(5), 2, 1), throwsArgumentError);
  });

  test('the colour cube image holds every grid colour, black first and white last', () {
    final cube = colourCube(n: 5);
    expect(cube.width, 71);
    expect(cube.height, 2);
    expect(cube.pixel(0, 0).r, 0);
    final seen = <int>{};
    for (var i = 0; i < 125; i++) {
      final o = i * 4;
      seen.add((cube.rgba[o] << 16) | (cube.rgba[o + 1] << 8) | cube.rgba[o + 2]);
    }
    expect(seen.length, 125);
    expect(seen.contains(0xffffff), isTrue);
  });

  test('ffmpeg with an identity LUT returns the input unchanged (both interpolations)', () async {
    final cube = File('${work.path}/identity.cube')..writeAsStringSync(Lut3d.identity().toCube());
    final source = colourCube(n: 9);
    for (final interp in ['trilinear', 'tetrahedral']) {
      final out = await renderWithFfmpeg(source, cube.path, interp, work);
      final parity = measureParity(source, out);
      expect(parity.max, lessThan(0.6), reason: interp);
    }
  });

  test('a bad LUT path surfaces ffmpeg’s error', () async {
    await expectLater(renderWithFfmpeg(colourCube(n: 3), '${work.path}/missing.cube', 'trilinear', work), throwsA(isA<ProcessException>()));
  });

  test('the tiled texture model of an identity LUT is within 8-bit rounding', () {
    final source = colourCube(n: 9);
    expect(measureParity(source, renderWithTiledTexture(source, Lut3d.identity())).max, lessThan(1.0));
  });

  test('measureAll produces one row per profile, image and path; worstByPath pools them', () async {
    final rows = await measureAll([BuiltInProfiles.natural], {'cube': colourCube(n: 5)}, work);
    expect(rows.map((r) => r.path), parityPaths);
    expect(rows.first.toJson().keys, containsAll(['profile', 'image', 'path', 'mean', 'p95', 'max', 'passes']));
    final worst = worstByPath(rows);
    expect(worst.keys, parityPaths);
    expect(worst['dart-lut-trilinear']!['mean'], rows.first.result.mean);
  });
}
