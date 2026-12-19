/// Spike S5 integrity checker: compares what the capture journal says was saved, what the device database
/// and media folder hold, and what the server stores. Pure: callers build the snapshots.
library;

/// One kind of inconsistency the kill-loop must never produce.
enum IssueKind {
  /// A capture the app reported as saved is missing from the database.
  lostCapture,

  /// The database has a Memory nobody ever started capturing (should be impossible).
  phantomMemory,

  /// An asset row points at a file that does not exist.
  missingFile,

  /// A file's bytes no longer match the SHA-256 recorded at capture.
  corruptFile,

  /// A media folder with no Memory, still there after start-up cleanup.
  orphanDirectory,

  /// An upload that did not finish after the final drain.
  unsyncedUpload,

  /// A local Memory or asset that the server does not have (or has but not verified).
  missingOnServer,

  /// A server Memory or asset the device does not know: a duplicate from a retried request.
  duplicateOnServer,

  /// The account is charged for more or fewer bytes than the unique local assets add up to.
  storageMismatch,
}

class Issue {
  const Issue(this.kind, this.detail);
  final IssueKind kind;
  final String detail;

  Map<String, String> toJson() => {'kind': kind.name, 'detail': detail};

  @override
  String toString() => '${kind.name}: $detail';
}

class Journal {
  Journal({required this.intents, required this.committed});

  /// Parses the driver's journal: `intent <id>` before commitCapture, `committed <id>` after it returned.
  /// A torn last line (killed mid-write) is ignored.
  factory Journal.parse(String text) {
    final intents = <String>{};
    final committed = <String>{};
    for (final line in text.split('\n')) {
      final parts = line.trim().split(' ');
      if (parts.length != 2 || parts[1].length < 8) continue;
      if (parts[0] == 'intent') intents.add(parts[1]);
      if (parts[0] == 'committed') committed.add(parts[1]);
    }
    return Journal(intents: intents, committed: committed);
  }

  final Set<String> intents;
  final Set<String> committed;
}

class LocalAsset {
  const LocalAsset({required this.id, required this.memoryId, required this.role, required this.bytes, required this.sha256, required this.fileSha256, required this.jobState});
  final String id;
  final String memoryId;
  final String role;
  final int bytes;
  final String sha256;

  /// SHA-256 of the file on disk now, or null when the file is missing.
  final String? fileSha256;

  /// Upload job state, or null when the asset has no job.
  final String? jobState;
}

class LocalSnapshot {
  const LocalSnapshot({required this.memoryIds, required this.assets, required this.mediaDirectories});
  final Set<String> memoryIds;
  final List<LocalAsset> assets;

  /// Names of the folders under the media root (one per Memory).
  final Set<String> mediaDirectories;
}

class ServerAsset {
  const ServerAsset({required this.id, required this.role, required this.bytes, required this.status});
  final String id;
  final String role;
  final int bytes;
  final String status;
}

class ServerSnapshot {
  const ServerSnapshot({required this.memories, required this.usedBytes});

  /// Memory id -> its assets (originals the device uploaded plus anything the worker derived).
  final Map<String, List<ServerAsset>> memories;
  final int usedBytes;
}

/// Roles the worker can derive itself (services/api/src/modules/media/transcode.ts). A server asset with one
/// of these roles that the device did not upload is a derived rendition, not a duplicate.
const Set<String> derivedRoles = {'motion_web', 'video_web', 'video_poster', 'photo_display', 'thumbnail'};

bool _isDerived(ServerAsset s, Map<String, LocalAsset> localAssets) => !localAssets.containsKey(s.id) && derivedRoles.contains(s.role);

List<Issue> check({required Journal journal, required LocalSnapshot local, ServerSnapshot? server}) {
  final issues = <Issue>[];
  for (final id in journal.committed) {
    if (!local.memoryIds.contains(id)) issues.add(Issue(IssueKind.lostCapture, id));
  }
  for (final id in local.memoryIds) {
    if (!journal.intents.contains(id)) issues.add(Issue(IssueKind.phantomMemory, id));
  }
  for (final a in local.assets) {
    if (a.fileSha256 == null) {
      issues.add(Issue(IssueKind.missingFile, '${a.memoryId}/${a.role}'));
    } else if (a.fileSha256 != a.sha256) {
      issues.add(Issue(IssueKind.corruptFile, '${a.memoryId}/${a.role}'));
    }
    if (a.jobState != null && a.jobState != 'synced') issues.add(Issue(IssueKind.unsyncedUpload, '${a.memoryId}/${a.role} is ${a.jobState}'));
  }
  for (final dir in local.mediaDirectories) {
    if (!local.memoryIds.contains(dir)) issues.add(Issue(IssueKind.orphanDirectory, dir));
  }
  if (server != null) {
    final localAssets = {for (final a in local.assets) a.id: a};
    for (final id in local.memoryIds) {
      if (!server.memories.containsKey(id)) issues.add(Issue(IssueKind.missingOnServer, 'memory $id'));
    }
    for (final a in local.assets) {
      final remote = server.memories[a.memoryId]?.where((s) => s.id == a.id).toList() ?? const <ServerAsset>[];
      if (remote.isEmpty) {
        if (server.memories.containsKey(a.memoryId)) issues.add(Issue(IssueKind.missingOnServer, 'asset ${a.memoryId}/${a.role}'));
      } else if (remote.single.status != 'verified' || remote.single.bytes != a.bytes) {
        issues.add(Issue(IssueKind.missingOnServer, 'asset ${a.memoryId}/${a.role} is ${remote.single.status} with ${remote.single.bytes} bytes'));
      }
    }
    for (final entry in server.memories.entries) {
      if (!local.memoryIds.contains(entry.key)) {
        issues.add(Issue(IssueKind.duplicateOnServer, 'memory ${entry.key}'));
        continue;
      }
      final roles = <String>{};
      for (final s in entry.value) {
        if (_isDerived(s, localAssets)) continue;
        if (!localAssets.containsKey(s.id) || !roles.add(s.role)) issues.add(Issue(IssueKind.duplicateOnServer, 'asset ${entry.key}/${s.role} (${s.id})'));
      }
    }
    // Identical bytes are stored once (SYNC-004), so the charge is the sum over unique SHA-256s.
    final unique = <String, int>{};
    for (final a in local.assets) {
      unique[a.sha256] = a.bytes;
    }
    final derivedBytes = server.memories.values.expand((l) => l).where((s) => _isDerived(s, localAssets)).fold<int>(0, (t, s) => t + s.bytes);
    final expected = unique.values.fold<int>(0, (t, b) => t + b) + derivedBytes;
    if (server.usedBytes != expected) issues.add(Issue(IssueKind.storageMismatch, 'server charges ${server.usedBytes} bytes, expected $expected'));
  }
  return issues;
}
