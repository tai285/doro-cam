/// Spike S7 measurement code: renders fixture images through the reference renderer (exact pipeline and
/// LUT paths) and through ffmpeg's `lut3d` filter, then compares them with ΔE2000 (PRF-009).
library;

import 'dart:io';
import 'dart:typed_data';

import 'package:doro_cam/profiles/image_profile.dart';
import 'package:doro_cam/profiles/lut.dart';
import 'package:doro_cam/profiles/renderer.dart';
import 'package:doro_cam/profiles/shader_params.dart';

/// Binary PPM (P6) of an image's RGB channels: the simplest lossless input ffmpeg reads.
Uint8List encodePpm(ImageBuffer image) {
  final header = '${'P6\n'}${image.width} ${image.height}\n255\n'.codeUnits;
  final out = Uint8List(header.length + image.width * image.height * 3)..setAll(0, header);
  var o = header.length;
  for (var i = 0; i < image.rgba.length; i += 4) {
    out[o++] = image.rgba[i];
    out[o++] = image.rgba[i + 1];
    out[o++] = image.rgba[i + 2];
  }
  return out;
}

/// Builds an image from raw RGB24 bytes (what ffmpeg writes with `-f rawvideo -pix_fmt rgb24`).
ImageBuffer fromRgb24(Uint8List rgb, int width, int height) {
  if (rgb.length != width * height * 3) {
    throw ArgumentError('expected ${width * height * 3} bytes, got ${rgb.length}');
  }
  final image = ImageBuffer(width, height);
  for (var p = 0, i = 0; p < width * height; p++, i += 3) {
    image.rgba[p * 4] = rgb[i];
    image.rgba[p * 4 + 1] = rgb[i + 1];
    image.rgba[p * 4 + 2] = rgb[i + 2];
    image.rgba[p * 4 + 3] = 255;
  }
  return image;
}

/// Every colour of an n×n×n grid (default 17³ = 4913 colours) laid out as one image, so parity covers the
/// whole cube and not only the colours in the fixture scenes.
ImageBuffer colourCube({int n = 17}) {
  final count = n * n * n;
  final width = 71;
  final height = (count + width - 1) ~/ width;
  final image = ImageBuffer(width, height);
  for (var i = 0; i < width * height; i++) {
    final c = i < count ? i : count - 1;
    final r = c % n, g = (c ~/ n) % n, b = c ~/ (n * n);
    final o = i * 4;
    image.rgba[o] = (r * 255 / (n - 1)).round();
    image.rgba[o + 1] = (g * 255 / (n - 1)).round();
    image.rgba[o + 2] = (b * 255 / (n - 1)).round();
    image.rgba[o + 3] = 255;
  }
  return image;
}

/// Renders [source] through ffmpeg `lut3d` with [cubeFile] and the given interpolation.
Future<ImageBuffer> renderWithFfmpeg(ImageBuffer source, String cubeFile, String interp, Directory work) async {
  final input = File('${work.path}/in-${source.width}x${source.height}.ppm');
  await input.writeAsBytes(encodePpm(source));
  final result = await Process.run(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-i', input.path, '-vf', 'lut3d=file=$cubeFile:interp=$interp', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    stdoutEncoding: null,
  );
  if (result.exitCode != 0) {
    throw ProcessException('ffmpeg', const [], '${result.stderr}', result.exitCode);
  }
  return fromRgb24(Uint8List.fromList(result.stdout as List<int>), source.width, source.height);
}

/// The CPU model of the GPU preview's colour path: the 8-bit tiled texture with bilinear + slice lerp.
ImageBuffer renderWithTiledTexture(ImageBuffer source, Lut3d lut) {
  final texture = TiledLutTexture.forLut(lut);
  final out = ImageBuffer(source.width, source.height);
  for (var y = 0; y < source.height; y++) {
    for (var x = 0; x < source.width; x++) {
      final c = source.pixel(x, y);
      out.setPixel(x, y, texture.lookup(c.r, c.g, c.b));
    }
  }
  return out;
}

/// One comparison: a renderer path against the exact pipeline for one profile and one image.
class ParityRow {
  ParityRow(this.profile, this.image, this.path, this.result);
  final String profile;
  final String image;
  final String path;
  final ParityResult result;

  Map<String, Object> toJson() => {'profile': profile, 'image': image, 'path': path, 'mean': result.mean, 'p95': result.p95, 'max': result.max, 'passes': result.passes()};
}

/// Paths compared against the exact (un-tabulated) colour pipeline.
const List<String> parityPaths = ['dart-lut-trilinear', 'tiled-texture-8bit', 'ffmpeg-trilinear', 'ffmpeg-tetrahedral'];

/// Runs every path for every profile and image. Grain and vignette are excluded, as the spec says.
Future<List<ParityRow>> measureAll(List<ImageProfile> profiles, Map<String, ImageBuffer> images, Directory work) async {
  const renderer = ProfileRenderer();
  final rows = <ParityRow>[];
  for (final profile in profiles) {
    final lut = compileProfile(profile);
    final cube = File('${work.path}/${profile.id}-v${profile.version}.cube');
    await cube.writeAsString(lut.toCube(title: '${profile.id} v${profile.version}'));
    for (final entry in images.entries) {
      final exact = renderer.render(entry.value, profile, colorPath: ColorPath.exact, applyEffects: false);
      final outputs = <String, ImageBuffer>{
        'dart-lut-trilinear': renderer.render(entry.value, profile, lut: lut, applyEffects: false),
        'tiled-texture-8bit': renderWithTiledTexture(entry.value, lut),
        'ffmpeg-trilinear': await renderWithFfmpeg(entry.value, cube.path, 'trilinear', work),
        'ffmpeg-tetrahedral': await renderWithFfmpeg(entry.value, cube.path, 'tetrahedral', work),
      };
      for (final path in parityPaths) {
        rows.add(ParityRow(profile.id, entry.key, path, measureParity(exact, outputs[path]!)));
      }
    }
  }
  return rows;
}

/// Pooled worst case per path: the highest mean and highest p95 over all profiles and images.
Map<String, Map<String, double>> worstByPath(List<ParityRow> rows) {
  final out = <String, Map<String, double>>{};
  for (final row in rows) {
    final w = out.putIfAbsent(row.path, () => {'mean': 0, 'p95': 0, 'max': 0});
    if (row.result.mean > w['mean']!) w['mean'] = row.result.mean;
    if (row.result.p95 > w['p95']!) w['p95'] = row.result.p95;
    if (row.result.max > w['max']!) w['max'] = row.result.max;
  }
  return out;
}
