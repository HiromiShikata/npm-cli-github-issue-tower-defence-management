export type ProcessKind = 'claude-worker' | 'codex-launcher' | 'other';

export type SubagentRecord = {
  agentId: string;
  finished: boolean;
  requestShape: 'foreground' | 'background' | null;
  toolUseId: string | null;
  parentAgentId: string | null;
  startedAtMs: number | null;
};

export type SubagentEndEvidence = {
  toolResultIds: ReadonlySet<string>;
  notificationIds: ReadonlySet<string>;
};

const isSubagentEnded = (
  subagent: SubagentRecord,
  byAgentId: Map<string, SubagentRecord>,
  evidence: SubagentEndEvidence,
  workerStartedAtMs: number,
  visiting: Set<string>,
): boolean => {
  if (subagent.finished) return true;
  if (subagent.toolUseId !== null) {
    const endedIds =
      subagent.requestShape === 'background'
        ? evidence.notificationIds
        : evidence.toolResultIds;
    if (endedIds.has(subagent.toolUseId)) return true;
  }
  if (subagent.startedAtMs !== null && subagent.startedAtMs < workerStartedAtMs)
    return true;
  if (
    subagent.parentAgentId !== null &&
    !visiting.has(subagent.parentAgentId)
  ) {
    const parent = byAgentId.get(subagent.parentAgentId);
    if (parent !== undefined) {
      visiting.add(parent.agentId);
      if (
        isSubagentEnded(
          parent,
          byAgentId,
          evidence,
          workerStartedAtMs,
          visiting,
        )
      )
        return true;
    }
  }
  return false;
};

export const countUnfinishedSubagents = (
  subagents: SubagentRecord[],
  evidence: SubagentEndEvidence,
  workerStartedAtMs: number,
): number => {
  const byAgentId = new Map(subagents.map((agent) => [agent.agentId, agent]));
  return subagents.filter(
    (agent) =>
      !isSubagentEnded(
        agent,
        byAgentId,
        evidence,
        workerStartedAtMs,
        new Set([agent.agentId]),
      ),
  ).length;
};

export type WorkerSubagentSession = {
  sessionId: string;
  subagents: SubagentRecord[];
  evidence: SubagentEndEvidence;
};

export type WorkerSubagentSnapshot = {
  pid: number;
  startedAtMs: number;
  sessions: WorkerSubagentSession[];
};

const latestStartedWorker = (
  workers: WorkerSubagentSnapshot[],
): WorkerSubagentSnapshot =>
  workers.reduce((latest, worker) =>
    worker.startedAtMs > latest.startedAtMs ? worker : latest,
  );

export const ownerOfSubagent = (
  sharingWorkers: WorkerSubagentSnapshot[],
  subagentStartedAtMs: number | null,
): WorkerSubagentSnapshot => {
  const startedBefore =
    subagentStartedAtMs === null
      ? []
      : sharingWorkers.filter(
          (worker) => worker.startedAtMs <= subagentStartedAtMs,
        );
  return latestStartedWorker(
    startedBefore.length > 0 ? startedBefore : sharingWorkers,
  );
};

export const countOwnedUnfinishedSubagents = (
  workers: WorkerSubagentSnapshot[],
): Map<number, number> => {
  const counts = new Map<number, number>(
    workers.map((worker) => [worker.pid, 0]),
  );
  const workersBySession = new Map<string, WorkerSubagentSnapshot[]>();
  const sessionBySessionId = new Map<string, WorkerSubagentSession>();
  for (const worker of workers)
    for (const session of worker.sessions) {
      workersBySession.set(session.sessionId, [
        ...(workersBySession.get(session.sessionId) ?? []),
        worker,
      ]);
      if (!sessionBySessionId.has(session.sessionId))
        sessionBySessionId.set(session.sessionId, session);
    }
  for (const [sessionId, sharingWorkers] of workersBySession) {
    const session = sessionBySessionId.get(sessionId);
    if (session === undefined) continue;
    const byAgentId = new Map(
      session.subagents.map((agent) => [agent.agentId, agent]),
    );
    for (const subagent of session.subagents) {
      const owner = ownerOfSubagent(sharingWorkers, subagent.startedAtMs);
      if (
        isSubagentEnded(
          subagent,
          byAgentId,
          session.evidence,
          owner.startedAtMs,
          new Set([subagent.agentId]),
        )
      )
        continue;
      counts.set(owner.pid, (counts.get(owner.pid) ?? 0) + 1);
    }
  }
  return counts;
};

export type ProcessFact = {
  pid: number;
  ppid: number;
  kind: ProcessKind;
  workerKey: string | null;
  sessionIds: string[];
  startedAtMs?: number | null;
  unfinishedClaudeSubagentCount: number | null;
  claudeSessions?: WorkerSubagentSession[];
};

export type RunningSubagentCounts = {
  claudeByWorkerKey: Map<string, number>;
  codexByWorkerKey: Map<string, number>;
  unreadableWorkerPids: number[];
  unmeasuredWorkerKeys: string[];
  unattributedCodexPids: number[];
};

// Fills `unfinishedClaudeSubagentCount` of every worker whose subagent sessions
// were read, so that a session held by several workers is counted once, for the
// worker that owns each subagent.
export const withOwnedClaudeCounts = (facts: ProcessFact[]): ProcessFact[] => {
  const snapshots: WorkerSubagentSnapshot[] = [];
  for (const fact of facts)
    if (
      fact.kind === 'claude-worker' &&
      fact.claudeSessions !== undefined &&
      fact.startedAtMs !== undefined &&
      fact.startedAtMs !== null
    )
      snapshots.push({
        pid: fact.pid,
        startedAtMs: fact.startedAtMs,
        sessions: fact.claudeSessions,
      });
  const ownedCounts = countOwnedUnfinishedSubagents(snapshots);
  return facts.map((fact) =>
    ownedCounts.has(fact.pid)
      ? {
          ...fact,
          unfinishedClaudeSubagentCount: ownedCounts.get(fact.pid) ?? 0,
        }
      : fact,
  );
};

export const countRunningSubagentsByWorkerKey = (
  inputFacts: ProcessFact[],
): RunningSubagentCounts => {
  const facts = withOwnedClaudeCounts(inputFacts);
  const byPid = new Map(facts.map((fact) => [fact.pid, fact]));
  const claudeByWorkerKey = new Map<string, number>();
  const codexByWorkerKey = new Map<string, number>();
  const unreadableWorkerPids: number[] = [];
  const unmeasuredWorkerKeys = new Set<string>();
  const unattributedCodexPids: number[] = [];
  for (const fact of facts) {
    if (fact.kind === 'claude-worker') {
      const count = fact.unfinishedClaudeSubagentCount;
      if (count === null) {
        unreadableWorkerPids.push(fact.pid);
        if (fact.workerKey !== null) unmeasuredWorkerKeys.add(fact.workerKey);
      } else if (fact.workerKey !== null) {
        claudeByWorkerKey.set(
          fact.workerKey,
          (claudeByWorkerKey.get(fact.workerKey) ?? 0) + count,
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
      const owner = codexOwnerOf(matchingWorkers, fact.startedAtMs ?? null);
      if (owner?.workerKey) {
        codexByWorkerKey.set(
          owner.workerKey,
          (codexByWorkerKey.get(owner.workerKey) ?? 0) + 1,
        );
        continue;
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

const codexOwnerOf = (
  matchingWorkers: ProcessFact[],
  codexStartedAtMs: number | null,
): ProcessFact | undefined => {
  if (matchingWorkers.length === 0) return undefined;
  if (codexStartedAtMs === null)
    return matchingWorkers.length === 1 ? matchingWorkers[0] : undefined;
  const startedBefore = matchingWorkers.filter(
    (worker) =>
      worker.startedAtMs !== undefined &&
      worker.startedAtMs !== null &&
      worker.startedAtMs <= codexStartedAtMs,
  );
  if (startedBefore.length === 0) return undefined;
  return startedBefore.reduce((latest, worker) =>
    (worker.startedAtMs ?? 0) > (latest.startedAtMs ?? 0) ? worker : latest,
  );
};
