/// Spike S5 driver. Runs the real data layer on a database file and is killed with SIGKILL by kill_loop.sh.
///
///   dart run doro_spike_s5:driver loop  <root> <api> <email> <password>   capture + sync until killed
///   dart run doro_spike_s5:driver drain <root> <api> <email> <password>   sync until every upload is done
///   dart run doro_spike_s5:driver check <root> <api> <email> <password>   print the integrity report (JSON)
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:doro_cam/data/data_layer.dart';
import 'package:doro_cam/data/models.dart';
import 'package:doro_spike_s5/checker.dart';
import 'package:doro_spike_s5/driver_support.dart';

Future<void> main(List<String> args) async {
  if (args.length != 5) {
    stderr.writeln('usage: driver loop|drain|check <root> <api> <email> <password>');
    exit(64);
  }
  final [mode, root, api, email, password] = args;
  final paths = DriverPaths(Directory(root)..createSync(recursive: true));
  final data = await openLayer(paths, Uri.parse(api));
  // Start-up housekeeping exactly as the app does it (bootstrap.dart _housekeeping): default grace period.
  final recovered = await data.memories.recoverOrphans();
  if (await paths.token.exists() == false) {
    await data.auth.signIn(email: email, password: password);
  } else {
    await data.auth.restore();
  }
  switch (mode) {
    case 'loop':
      stdout.writeln('started recovered=$recovered');
      await _loop(data, paths);
    case 'drain':
      // The final start after the kill-loop: anything left behind by a kill is now past its grace period.
      final late = await data.memories.recoverOrphans(grace: Duration.zero);
      final ok = await _drain(data);
      stdout.writeln(jsonEncode({'recoveredAtStart': recovered, 'recoveredAfterGrace': late, 'drained': ok}));
      await data.close();
      exit(ok ? 0 : 1);
    case 'check':
      final journal = Journal.parse(paths.journal.existsSync() ? paths.journal.readAsStringSync() : '');
      final local = await localSnapshot(data, paths);
      final issues = check(journal: journal, local: local, server: await serverSnapshot(data));
      stdout.writeln(const JsonEncoder.withIndent('  ').convert({
        'intents': journal.intents.length,
        'committed': journal.committed.length,
        'memories': local.memoryIds.length,
        'assets': local.assets.length,
        'issues': issues.map((i) => i.toJson()).toList(),
        'issueCounts': {for (final k in IssueKind.values) k.name: issues.where((i) => i.kind == k).length},
      }));
      await data.close();
      exit(issues.isEmpty ? 0 : 1);
    default:
      stderr.writeln('unknown mode $mode');
      exit(64);
  }
}

/// Captures and syncs concurrently until killed. Nothing here waits for the kill: SIGKILL can land anywhere.
Future<void> _loop(DataLayer data, DriverPaths paths) async {
  final random = Random();
  var n = paths.journal.existsSync() ? paths.journal.readAsLinesSync().length : 0;
  final capturing = () async {
    while (true) {
      final draft = await newDraft(paths.staging, n++, random);
      appendDurably(paths.journal, 'intent ${draft.id}');
      await data.memories.commitCapture(draft);
      appendDurably(paths.journal, 'committed ${draft.id}');
      await Future<void>.delayed(Duration(milliseconds: random.nextInt(150)));
    }
  }();
  final syncing = () async {
    while (true) {
      await data.sync.syncOnce();
      await Future<void>.delayed(const Duration(milliseconds: 50));
    }
  }();
  await Future.any([capturing, syncing]);
}

Future<bool> _drain(DataLayer data) async {
  final deadline = DateTime.now().add(const Duration(minutes: 10));
  while (DateTime.now().isBefore(deadline)) {
    await data.sync.syncOnce();
    final jobs = await data.db.select(data.db.uploadJobs).get();
    if (jobs.every((j) => j.state == UploadStates.synced)) return true;
    await Future<void>.delayed(const Duration(seconds: 1));
  }
  return false;
}
