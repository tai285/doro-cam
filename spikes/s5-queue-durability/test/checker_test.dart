// Spike S5 integrity checker: every inconsistency type is detected. [SYNC-001] [NFR-002]
import 'package:doro_spike_s5/checker.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const m1 = 'memory-aaaaaaaa-1';
  const m2 = 'memory-bbbbbbbb-2';
  LocalAsset asset(String memoryId, String role, {String? id, String sha = 'sha-1', String? file = 'sha-1', String? job = 'synced', int bytes = 100}) =>
      LocalAsset(id: id ?? '$memoryId-$role', memoryId: memoryId, role: role, bytes: bytes, sha256: sha, fileSha256: file, jobState: job);
  ServerAsset remote(String memoryId, String role, {String? id, String status = 'verified', int bytes = 100}) => ServerAsset(id: id ?? '$memoryId-$role', role: role, bytes: bytes, status: status);

  final journal = Journal(intents: {m1, m2}, committed: {m1, m2});
  final local = LocalSnapshot(memoryIds: {m1, m2}, assets: [asset(m1, 'photo_original'), asset(m2, 'photo_original', sha: 'sha-2', file: 'sha-2')], mediaDirectories: {m1, m2});
  final server = ServerSnapshot(memories: {m1: [remote(m1, 'photo_original')], m2: [remote(m2, 'photo_original')]}, usedBytes: 200);

  Set<IssueKind> kinds(List<Issue> issues) => issues.map((i) => i.kind).toSet();

  test('a consistent device and server produce no issues', () {
    expect(check(journal: journal, local: local, server: server), isEmpty);
  });

  test('the journal parser keeps complete lines and ignores a torn last line', () {
    final j = Journal.parse('intent $m1\ncommitted $m1\nintent $m2\ncommi');
    expect(j.intents, {m1, m2});
    expect(j.committed, {m1});
  });

  test('lost capture: committed in the journal, absent from the database', () {
    final l = LocalSnapshot(memoryIds: {m1}, assets: [asset(m1, 'photo_original')], mediaDirectories: {m1});
    expect(kinds(check(journal: journal, local: l)), {IssueKind.lostCapture});
  });

  test('an intent without commit that is absent is fine (the kill came first)', () {
    final j = Journal(intents: {m1, m2}, committed: {m1});
    final l = LocalSnapshot(memoryIds: {m1}, assets: [asset(m1, 'photo_original')], mediaDirectories: {m1});
    expect(check(journal: j, local: l), isEmpty);
  });

  test('phantom memory: in the database but never started', () {
    final j = Journal(intents: {m1}, committed: {m1});
    expect(kinds(check(journal: j, local: local)), {IssueKind.phantomMemory});
  });

  test('missing and corrupt files', () {
    final l = LocalSnapshot(memoryIds: {m1, m2}, assets: [asset(m1, 'photo_original', file: null), asset(m2, 'photo_original', file: 'other')], mediaDirectories: {m1, m2});
    expect(kinds(check(journal: journal, local: l)), {IssueKind.missingFile, IssueKind.corruptFile});
  });

  test('orphan directory and unfinished upload', () {
    final l = LocalSnapshot(memoryIds: {m1, m2}, assets: [asset(m1, 'photo_original', job: 'backoff'), asset(m2, 'photo_original', sha: 'sha-2', file: 'sha-2')], mediaDirectories: {m1, m2, 'stray'});
    final issues = check(journal: journal, local: l);
    expect(kinds(issues), {IssueKind.orphanDirectory, IssueKind.unsyncedUpload});
    expect(issues.firstWhere((i) => i.kind == IssueKind.unsyncedUpload).detail, contains('backoff'));
  });

  test('missing on the server: a memory, an asset, or an asset not verified', () {
    final noMemory = ServerSnapshot(memories: {m1: [remote(m1, 'photo_original')]}, usedBytes: 100);
    expect(kinds(check(journal: journal, local: local, server: noMemory)), contains(IssueKind.missingOnServer));
    final noAsset = ServerSnapshot(memories: {m1: [remote(m1, 'photo_original')], m2: []}, usedBytes: 200);
    expect(check(journal: journal, local: local, server: noAsset).where((i) => i.kind == IssueKind.missingOnServer).single.detail, contains('asset'));
    final pending = ServerSnapshot(memories: {m1: [remote(m1, 'photo_original')], m2: [remote(m2, 'photo_original', status: 'pending')]}, usedBytes: 200);
    expect(check(journal: journal, local: local, server: pending).single.detail, contains('pending'));
  });

  test('duplicates on the server: an unknown memory, an unknown asset, a second asset of the same role', () {
    final extraMemory = ServerSnapshot(memories: {...server.memories, 'memory-cccccccc-3': [remote('memory-cccccccc-3', 'photo_original')]}, usedBytes: 200);
    expect(kinds(check(journal: journal, local: local, server: extraMemory)), {IssueKind.duplicateOnServer});
    final extraAsset = ServerSnapshot(memories: {m1: [remote(m1, 'photo_original'), remote(m1, 'photo_original', id: 'retry')], m2: [remote(m2, 'photo_original')]}, usedBytes: 200);
    expect(kinds(check(journal: journal, local: local, server: extraAsset)), {IssueKind.duplicateOnServer});
  });

  test('derived renditions are not duplicates and count towards storage', () {
    final derived = ServerSnapshot(memories: {m1: [remote(m1, 'photo_original'), remote(m1, 'thumbnail', id: 'gen', bytes: 10)], m2: [remote(m2, 'photo_original')]}, usedBytes: 210);
    expect(check(journal: journal, local: local, server: derived), isEmpty);
  });

  test('storage mismatch, with identical bytes charged once', () {
    final same = LocalSnapshot(memoryIds: {m1, m2}, assets: [asset(m1, 'photo_original'), asset(m2, 'photo_original')], mediaDirectories: {m1, m2});
    expect(check(journal: journal, local: same, server: ServerSnapshot(memories: server.memories, usedBytes: 100)), isEmpty);
    final issues = check(journal: journal, local: same, server: ServerSnapshot(memories: server.memories, usedBytes: 200));
    expect(issues.single.kind, IssueKind.storageMismatch);
    expect(issues.single.toJson(), {'kind': 'storageMismatch', 'detail': 'server charges 200 bytes, expected 100'});
    expect(issues.single.toString(), startsWith('storageMismatch: '));
  });
}
