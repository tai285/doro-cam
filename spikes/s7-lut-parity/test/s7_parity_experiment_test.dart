// Spike S7 experiment: every shipped profile, the standard fixture set and a 17³ colour cube, through the
// Dart LUT path, the CPU model of the GPU texture path and ffmpeg lut3d (trilinear and tetrahedral), each
// against the exact colour pipeline. Writes spikes/out/s7-report.json. [PRF-009]
import 'dart:convert';
import 'dart:io';

import 'package:doro_cam/profiles/builtin_profiles.dart';
import 'package:doro_cam/profiles/fixtures.dart';
import 'package:doro_spike_s7/parity.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('S7: every renderer path meets mean ΔE2000 ≤ 2.0 and p95 ≤ 4.0 against the exact pipeline', () async {
    final work = Directory.systemTemp.createTempSync('s7-');
    addTearDown(() => work.deleteSync(recursive: true));
    final images = {...Fixtures.standardSet(), 'colour-cube-17': colourCube()};
    final rows = await measureAll(BuiltInProfiles.all, images, work);
    final worst = worstByPath(rows);
    final ffmpeg = await Process.run('ffmpeg', ['-hide_banner', '-version']);
    final report = {
      'ffmpeg': (ffmpeg.stdout as String).split('\n').first,
      'profiles': BuiltInProfiles.all.map((p) => '${p.id}@${p.version}').toList(),
      'images': images.map((k, v) => MapEntry(k, '${v.width}x${v.height}')),
      'worstByPath': worst,
      'rows': rows.map((r) => r.toJson()).toList(),
    };
    final out = File('${Directory.current.path}/../out/s7-report.json')..createSync(recursive: true);
    out.writeAsStringSync(const JsonEncoder.withIndent('  ').convert(report));
    // ignore: avoid_print
    print('S7 worst by path: ${jsonEncode(worst)}');
    for (final row in rows) {
      expect(row.result.passes(), isTrue, reason: '${row.profile} ${row.image} ${row.path}: ${row.result}');
    }
  }, timeout: const Timeout(Duration(minutes: 5)));
}
