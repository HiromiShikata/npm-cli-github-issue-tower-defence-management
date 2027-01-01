export type ProcessKind = 'claude-worker' | 'codex-launcher' | 'other';

export type ProcessFact = {
  pid: number;
  ppid: number;
  kind: ProcessKind;
  workerKey: string | null;
  unfinishedClaudeSubagentCount: number | null;
  sessionIds: string[];
};

export type RunningSubagentCounts = {
  claudeByWorkerKey: Map<string, number>;
  codexByWorkerKey: Map<string, number>;
  unreadableWorkerPids: number[];
  unmeasuredWorkerKeys: string[];
  unattributedCodexPids: number[];
};

export const countRunningSubagentsByWorkerKey = (
  facts: ProcessFact[],
): RunningSubagentCounts => {
  const byPid = new Map(facts.map((fact) => [fact.pid, fact]));
  const claudeByWorkerKey = new Map<string, number>();
  const codexByWorkerKey = new Map<string, number>();
  const unreadableWorkerPids: number[] = [];
  const unmeasuredWorkerKeys = new Set<string>();
  const unattributedCodexPids: number[] = [];
  for (const fact of facts) {
    if (fact.kind === 'claude-worker') {
      if (fact.unfinishedClaudeSubagentCount === null) {
        unreadableWorkerPids.push(fact.pid);
        if (fact.workerKey !== null) unmeasuredWorkerKeys.add(fact.workerKey);
      } else if (fact.workerKey !== null) {
        claudeByWorkerKey.set(
          fact.workerKey,
          (claudeByWorkerKey.get(fact.workerKey) ?? 0) +
            fact.unfinishedClaudeSubagentCount,
        );
      }
    }
    if (fact.kind !== 'codex-launcher') continue;
    const visited = new Set<number>();
    let parentPid = fact.ppid;
    const codexSessionId = fact.sessionIds[0] ?? '';
    let isChildCodexRun = false;
    let attributedToAncestor = false;
    while (!visited.has(parentPid)) {
      visited.add(parentPid);
      const parent = byPid.get(parentPid);
      if (parent === undefined) break;
      if (
        parent.kind === 'codex-launcher' &&
        codexSessionId !== '' &&
        parent.sessionIds[0] === codexSessionId
      ) {
        isChildCodexRun = true;
        break;
      }
      if (parent.kind === 'claude-worker' && parent.workerKey !== null) {
        codexByWorkerKey.set(
          parent.workerKey,
          (codexByWorkerKey.get(parent.workerKey) ?? 0) + 1,
        );
        attributedToAncestor = true;
        break;
      }
      parentPid = parent.ppid;
    }
    if (isChildCodexRun) continue;
    if (attributedToAncestor) continue;
    if (codexSessionId !== '') {
      const matchingWorkers = facts.filter(
        (candidate) =>
          candidate.kind === 'claude-worker' &&
          candidate.workerKey !== null &&
          candidate.sessionIds.includes(codexSessionId),
      );
      if (matchingWorkers.length === 1) {
        const workerKey = matchingWorkers[0].workerKey;
        if (workerKey !== null) {
          codexByWorkerKey.set(
            workerKey,
            (codexByWorkerKey.get(workerKey) ?? 0) + 1,
          );
          continue;
        }
      }
    }
    unattributedCodexPids.push(fact.pid);
  }
  return {
    claudeByWorkerKey,
    codexByWorkerKey,
    unreadableWorkerPids,
    unmeasuredWorkerKeys: [...unmeasuredWorkerKeys].sort(),
    unattributedCodexPids: unattributedCodexPids.sort(
      (left, right) => left - right,
    ),
  };
};
