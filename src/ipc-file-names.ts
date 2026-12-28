/**
 * File-name rules for the runner <-> host IPC directories.
 *
 * Runner requests are written as `${Date.now()}-${rand}.json`; host replies
 * to task requests are written next to them as `${type}_result_${requestId}.json`.
 * Telling the two apart by a hand-maintained prefix list let a new request
 * type (`feishu_capability`) have its reply re-read as a task and deleted
 * before the runner saw it, so the rule is structural instead.
 */

const IPC_RESULT_FILE_RE = /^[a-z][a-z0-9_]*_result_[A-Za-z0-9_-]+\.json$/;

export function isIpcResultFileName(name: string): boolean {
  return IPC_RESULT_FILE_RE.test(name);
}

/**
 * Request files carry a millisecond timestamp prefix. `readdir` order is
 * filesystem-defined (hash order on ext4), so sort before processing to keep
 * the runner's write order. Names without a numeric prefix sort after the
 * timestamped ones, by name.
 */
function timestampPrefix(name: string): number {
  const match = /^(\d+)-/.exec(name);
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

export function sortIpcRequestFileNames(names: readonly string[]): string[] {
  return [...names].sort((a, b) => {
    const ta = timestampPrefix(a);
    const tb = timestampPrefix(b);
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}
