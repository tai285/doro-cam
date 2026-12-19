/// Spike S5 driver plumbing: the real data layer (as `openDataLayer` in lib/platform/bootstrap.dart wires it,
/// minus Flutter plugins) on a database file, plus snapshots for the checker.
library;

import 'dart:async';
import 'dart:io';
import 'dart:math';

import 'package:crypto/crypto.dart' as crypto;
import 'package:doro_cam/api/auth_service.dart';
import 'package:doro_cam/data/data_layer.dart';
import 'package:doro_cam/data/models.dart';
import 'package:doro_cam/data/platform.dart';
import 'package:doro_cam/sync/connectivity.dart';
import 'package:doro_spike_s5/checker.dart';
import 'package:drift/native.dart';
import 'package:path/path.dart' as p;

/// Keeps the session token in a file so a killed driver signs in only once.
class FileTokenStore implements TokenStore {
  FileTokenStore(this.file);
  final File file;

  @override
  Future<String?> read() async => file.existsSync() ? file.readAsStringSync() : null;

  @override
  Future<void> write(String token) async => file.writeAsStringSync(token, flush: true);

  @override
  Future<void> delete() async {
    if (file.existsSync()) file.deleteSync();
  }
}

class AlwaysWifi implements ConnectivityMonitor {
  @override
  Future<NetworkKind> current() async => NetworkKind.wifi;

  @override
  Stream<NetworkKind> get changes => const Stream<NetworkKind>.empty();
}

/// Paths under the driver's root directory.
class DriverPaths {
  DriverPaths(this.root);
  final Directory root;
  File get database => File(p.join(root.path, 'doro.sqlite'));
  Directory get media => Directory(p.join(root.path, 'media'));
  Directory get staging => Directory(p.join(root.path, 'staging'));
  File get journal => File(p.join(root.path, 'journal.log'));
  File get token => File(p.join(root.path, 'token'));
}

/// The production data layer on [paths], with the production SQLite setup (busy_timeout; drift's file
/// database). Nothing here changes how the app persists data.
Future<DataLayer> openLayer(DriverPaths paths, Uri apiBase) async {
  await paths.media.create(recursive: true);
  return DataLayer.open(
    executor: NativeDatabase.createInBackground(paths.database, setup: (db) => db.execute('PRAGMA busy_timeout = 5000;')),
    mediaRoot: paths.media,
    apiBase: apiBase,
    tokens: FileTokenStore(paths.token),
    connectivity: AlwaysWifi(),
  );
}

/// Writes a line and forces it to disk before returning, so the journal is at least as durable as the app.
void appendDurably(File file, String line) {
  final handle = file.openSync(mode: FileMode.append);
  try {
    handle.writeStringSync('$line\n');
    handle.flushSync();
  } finally {
    handle.closeSync();
  }
}

/// A capture draft with files written to [staging], like the camera hands over finished files.
/// Every fifth capture is a Motion Memory with a 12 MiB clip, so multipart uploads are exercised too.
Future<CaptureDraft> newDraft(Directory staging, int n, Random random) async {
  await staging.create(recursive: true);
  final id = IdGenerator().newId();
  Future<String> file(String name, int size) async {
    final f = File(p.join(staging.path, '$id-$name'));
    final bytes = List<int>.generate(size, (_) => random.nextInt(256));
    await f.writeAsBytes(bytes, flush: true);
    return f.path;
  }

  final motion = n % 5 == 4;
  return CaptureDraft(
    id: id,
    kind: motion ? MemoryKinds.motion : MemoryKinds.photo,
    capturedAt: DateTime.now().toUtc(),
    capturedTz: 'UTC',
    experienceId: 'mirrorless',
    profileId: 'natural',
    profileVersion: 1,
    capture: const {'lensKind': 'wide', 'widthPx': 4000, 'heightPx': 3000},
    assets: [
      DraftAsset(role: AssetRoles.photoOriginal, path: await file('orig.jpg', 200 * 1024 + random.nextInt(300 * 1024)), mime: 'image/jpeg', width: 4000, height: 3000),
      DraftAsset(role: AssetRoles.thumbnail, path: await file('thumb.jpg', 8 * 1024), mime: 'image/jpeg', width: 512, height: 384),
      if (motion) DraftAsset(role: AssetRoles.motionClip, path: await file('clip.mp4', 12 * 1024 * 1024), mime: 'video/mp4', durationMs: 3000),
    ],
  );
}

Future<String?> _sha256(String? path) async {
  if (path == null) return null;
  final file = File(path);
  if (!file.existsSync()) return null;
  return (await crypto.sha256.bind(file.openRead()).first).toString();
}

Future<LocalSnapshot> localSnapshot(DataLayer data, DriverPaths paths) async {
  final db = data.db;
  final memories = (await db.select(db.memories).get()).map((m) => m.id).toSet();
  final jobs = {for (final j in await db.select(db.uploadJobs).get()) j.assetId: j.state};
  final assets = <LocalAsset>[];
  for (final a in await db.select(db.assets).get()) {
    assets.add(LocalAsset(id: a.id, memoryId: a.memoryId, role: a.role, bytes: a.bytes, sha256: a.sha256, fileSha256: await _sha256(a.localPath), jobState: jobs[a.id]));
  }
  final dirs = paths.media.existsSync() ? paths.media.listSync().whereType<Directory>().map((d) => p.basename(d.path)).toSet() : <String>{};
  return LocalSnapshot(memoryIds: memories, assets: assets, mediaDirectories: dirs);
}

Future<ServerSnapshot> serverSnapshot(DataLayer data) async {
  final memories = <String, List<ServerAsset>>{};
  String? cursor;
  do {
    final page = await data.api.listMemories(cursor: cursor, limit: 100);
    for (final m in page.items) {
      final full = await data.api.memory(m.id);
      memories[m.id] = [for (final a in full.assets) ServerAsset(id: a.id, role: a.role, bytes: a.bytes, status: a.status)];
    }
    cursor = page.nextCursor;
  } while (cursor != null);
  return ServerSnapshot(memories: memories, usedBytes: (await data.api.me()).usedBytes);
}
