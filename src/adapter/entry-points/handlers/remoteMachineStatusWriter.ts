import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import YAML from 'yaml';
import {
  cpuUsedPercentFromSamples,
  parseCpuSample,
  parseDiskUsedPercent,
  parseLoadAverages,
  parseMemoryUsedPercent,
  parseDiskWaitProcessCount,
  parseSwapUsedPercent,
  parseCpuRunqueueStateLine,
  parseIoPressureSome60,
} from '../../repositories/ProcHostMetricsRepository';
import {
  countRunningSubagentsByWorkerKey,
  ProcessFact,
  ProcessKind,
  SubagentRecord,
  WorkerSubagentSession,
} from '../../../domain/usecases/dashboard/CountRunningSubagentsUseCase';
import {
  readWorkerToolCallCounts,
  workerToolCallCountForHostname,
} from '../../repositories/FileSystemWorkerToolCallRepository';
import { withExclusiveFileLock } from '../../repositories/fileLock';
import {
  measureWorkerCpu,
  parseWorkerCpuMeasurement,
  type WorkerCpuSample,
  parseCgroupUserUsec,
} from '../../repositories/workerCpuUsage';
import {
  SshControlSocket,
  type SshInvocation,
} from '../../repositories/sshControlSocket';

export type WorkerHost = {
  name: string;
  address: string;
  port: number;
  user: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const parseWorkerHostsYaml = (text: string): WorkerHost[] => {
  const value: unknown = YAML.parse(text);
  if (!isRecord(value) || !Array.isArray(value.hosts)) {
    throw new Error('hosts must be an array');
  }
  return value.hosts.map((entry) => {
    if (!isRecord(entry)) throw new Error('host must be an object');
    const { name, address, user, port } = entry;
    if (
      typeof name !== 'string' ||
      name.trim() === '' ||
      typeof address !== 'string' ||
      address.trim() === '' ||
      typeof user !== 'string' ||
      user.trim() === '' ||
      typeof port !== 'number' ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      throw new Error('invalid worker host');
    }
    return { name, address, port, user };
  });
};

export const REMOTE_METRICS_SEPARATOR = '#TDPM-SEP';
export const REMOTE_SUBAGENT_FACTS_PERL_MISSING_MARKER = 'TDPM-PERL-MISSING';
const REMOTE_SUBAGENT_FACTS_PERL_PROGRAM = String.raw`use strict;
require Time::HiRes;
my $json_ok = eval { require JSON::PP; 1 };
my $json = $json_ok ? JSON::PP->new : undef;
sub slurp {
  my ($path) = @_;
  open my $fh, q{<}, $path or return;
  binmode $fh;
  local $/;
  my $data = <$fh>;
  close $fh;
  return defined $data ? $data : q{};
}
sub visible_names {
  my ($dir) = @_;
  opendir my $dh, $dir or return;
  my @names = grep { $_ !~ /\A\./ } readdir $dh;
  closedir $dh;
  return sort @names;
}
sub env_value {
  my ($environ, $name) = @_;
  (my $text = $environ) =~ tr/\0/\n/;
  my $value;
  for my $line (split /\n/, $text, -1) {
    $value = substr($line, length($name) + 1) if index($line, "$name=") == 0;
  }
  return $value;
}
sub start_ms {
  my ($stat, $proc) = @_;
  $stat =~ s/\n+\z//;
  $stat =~ s/.*\) //;
  my @fields = split / /, $stat;
  my $ticks = $fields[19];
  my $boot = slurp("$proc/stat");
  return undef unless defined $ticks && $ticks =~ /\A\d+\z/ && defined $boot && $boot =~ /^btime (\d+)$/m;
  return ($1 + $ticks / 100) * 1000;
}
sub ppid_of {
  my ($stat) = @_;
  $stat =~ s/\n+\z//;
  $stat =~ s/.*\) //;
  my @fields = split / /, $stat;
  return defined $fields[1] ? $fields[1] : 0;
}
sub cmdline_lines {
  my ($cmdline) = @_;
  (my $text = $cmdline) =~ tr/\0/\n/;
  return split /\n/, $text, -1;
}
sub base64 {
  my ($data) = @_;
  my $alphabet = join q{}, (q{A}..q{Z}), (q{a}..q{z}), (0..9), q{+}, q{/};
  my $bits = unpack q{B*}, $data;
  my $encoded = q{};
  for (my $offset = 0; $offset < length $bits; $offset += 6) {
    my $chunk = substr($bits, $offset, 6);
    $chunk .= q{0} x (6 - length $chunk);
    $encoded .= substr($alphabet, oct(qq{0b$chunk}), 1);
  }
  $encoded .= q{=} x ((4 - length($encoded) % 4) % 4);
  return $encoded;
}
sub decode_text {
  my ($text) = @_;
  return undef unless $json_ok && defined $text;
  return eval { $json->decode($text) };
}
sub is_true {
  my ($value) = @_;
  return ref($value) eq q{JSON::PP::Boolean} && $value ? 1 : 0;
}
sub notification_texts {
  my ($entry) = @_;
  my @texts;
  push @texts, $entry->{content} if ref($entry->{content}) eq q{} && defined $entry->{content};
  if (ref($entry->{message}) eq q{HASH}) {
    my $content = $entry->{message}{content};
    if (ref($content) eq q{} && defined $content) {
      push @texts, $content;
    } elsif (ref($content) eq q{ARRAY}) {
      for my $block (@{$content}) {
        next unless ref($block) eq q{HASH} && defined $block->{type} && $block->{type} eq q{text};
        push @texts, $block->{text} if ref($block->{text}) eq q{} && defined $block->{text};
      }
    }
  }
  return grep { $_ =~ m{\A\s*<task-notification>} } @texts;
}
sub subagent_id_of {
  my ($name) = @_;
  (my $id = $name) =~ s/\A(?:subagent|agent)-//;
  $id =~ s/\.meta\.json\z//;
  return $id;
}
sub session_lines {
  my ($pid, $config, $cwd, $started) = @_;
  my @out;
  (my $encoded_cwd = $cwd) =~ s/[^A-Za-z0-9]/-/g;
  my $project = "$config/projects/$encoded_cwd";
  for my $name (visible_names($project)) {
    next unless $name =~ /\.jsonl\z/;
    (my $session = $name) =~ s/\.jsonl\z//;
    my $modified = (Time::HiRes::stat("$project/$name"))[9];
    next unless defined $modified && $modified * 1000 >= $started;
    push @out, "$pid\tsession\t$session";
    my $subagents_dir = "$project/$session/subagents";
    my @records;
    for my $name (visible_names($subagents_dir)) {
      next unless $name =~ /\.meta\.json\z/;
      my $data = slurp("$subagents_dir/$name");
      my $meta = decode_text($data);
      die "meta\n" unless ref($meta) eq q{HASH};
      push @records, {
        id => subagent_id_of($name),
        encoded => base64($data),
        finished => is_true($meta->{finished}),
        tool => $meta->{toolUseId},
      };
    }
    my %wanted;
    for my $record (@records) {
      next if $record->{finished} || !defined $record->{tool} || ref($record->{tool}) ne q{} || $record->{tool} =~ /[\t\n]/;
      $wanted{$record->{tool}} = 1;
    }
    my (%tool_ids, %note_ids);
    if (%wanted) {
      my @files = ("$project/$session.jsonl");
      for my $record (@records) {
        push @files, "$subagents_dir/agent-$record->{id}.jsonl" unless $record->{finished};
      }
      for my $file (@files) {
        my $text = slurp($file);
        for my $line (defined $text ? split /\n/, $text : ()) {
          my $may_tool = index($line, q{"tool_use_id"}) >= 0;
          my $may_note = index($line, q{<task-notification>}) >= 0;
          next unless $may_tool || $may_note;
          my $entry = decode_text($line);
          next unless ref($entry) eq q{HASH};
          if ($may_tool && ref($entry->{message}) eq q{HASH} && ref($entry->{message}{content}) eq q{ARRAY}) {
            for my $block (@{$entry->{message}{content}}) {
              next unless ref($block) eq q{HASH} && defined $block->{type} && $block->{type} eq q{tool_result};
              my $id = $block->{tool_use_id};
              next unless defined $id && ref($id) eq q{} && $wanted{$id};
              $tool_ids{$id} = 1;
            }
          }
          if ($may_note) {
            for my $leaf (notification_texts($entry)) {
              while ($leaf =~ m{<tool-use-id>([^<]+)</tool-use-id>}g) {
                my $id = $1;
                $note_ids{$id} = 1 if $wanted{$id};
              }
            }
          }
        }
      }
    }
    for my $id (sort keys %tool_ids) { push @out, "$pid\tevidence\t$session\ttool\t$id"; }
    for my $id (sort keys %note_ids) { push @out, "$pid\tevidence\t$session\tnote\t$id"; }
    for my $record (@records) {
      if ($record->{finished}) {
        push @out, "$pid\tsubagent\t$session\t$record->{id}\t$record->{encoded}\t-\t-";
        next;
      }
      my $transcript = slurp("$subagents_dir/agent-$record->{id}.jsonl");
      if (!defined $transcript) {
        push @out, "$pid\tsubagent\t$session\t$record->{id}\t$record->{encoded}\t-\t0";
        next;
      }
      my ($first) = split /\n/, $transcript, 2;
      my $parsed = decode_text(defined $first ? $first : q{});
      my $timestamp = ref($parsed) eq q{HASH} && defined $parsed->{timestamp} && ref($parsed->{timestamp}) eq q{} ? $parsed->{timestamp} : q{-};
      $timestamp =~ tr/\t\n/  /;
      push @out, "$pid\tsubagent\t$session\t$record->{id}\t$record->{encoded}\t$timestamp\t1";
    }
  }
  return @out;
}
sub worker_lines {
  my ($pid, $dir, $proc, $stat) = @_;
  my $environ = slurp("$dir/environ");
  die "environ\n" unless defined $environ;
  my $config = env_value($environ, q{CLAUDE_CONFIG_DIR});
  if (!defined $config) {
    my $home = env_value($environ, q{HOME});
    $config = defined $home ? "$home/.claude" : q{.claude};
  }
  my $started = start_ms($stat, $proc);
  my $cwd = readlink("$dir/cwd");
  die "start\n" unless defined $started && defined $cwd;
  return ["$pid\tstarted\t" . sprintf(q{%.0f}, $started), session_lines($pid, $config, $cwd, $started)];
}
my $proc = defined $ENV{TDPM_PROC_DIR} && $ENV{TDPM_PROC_DIR} ne q{} ? $ENV{TDPM_PROC_DIR} : q{/proc};
for my $name (grep { /\A[0-9]/ } visible_names($proc)) {
  my $dir = "$proc/$name";
  next unless -d $dir;
  my $stat = slurp("$dir/stat");
  next unless defined $stat;
  my $ppid = ppid_of($stat);
  my $cmdline = slurp("$dir/cmdline");
  next unless defined $cmdline;
  my @lines = cmdline_lines($cmdline);
  my $first = @lines ? $lines[0] : q{};
  my ($base) = $first =~ m{([^/]*)\z};
  $base = q{} unless defined $base;
  my $issue;
  for my $i (1 .. $#lines) {
    if ($lines[$i - 1] eq q{-p} && index($lines[$i], q{Take ownership of }) == 0) {
      $issue = substr($lines[$i], length(q{Take ownership of }));
      last;
    }
  }
  if ($base eq q{claude} && defined $issue) {
    print "$name\t$ppid\tclaude-worker\t$issue\t-\n";
    my $worker_out = eval { worker_lines($name, $dir, $proc, $stat) };
    if (defined $worker_out) { print "$_\n" for @{$worker_out}; }
    else { print "$name\tmeta\t!\n"; print "$name\tunreadable\n"; }
    next;
  }
  my $node_codex = $base eq q{node} && defined $lines[1] && $lines[1] =~ m{/codex\z} && defined $lines[2] && $lines[2] eq q{exec};
  my $native_codex = $base eq q{codex} && defined $lines[1] && $lines[1] eq q{exec};
  if ($node_codex || $native_codex) {
    my $environ = slurp("$dir/environ");
    next unless defined $environ;
    print "$name\t$ppid\tcodex-launcher\t-\t-\n";
    my $started = start_ms($stat, $proc);
    print "$name\tstarted\t" . sprintf(q{%.0f}, $started) . "\n" if defined $started;
    my $session_id = env_value($environ, q{CLAUDE_CODE_SESSION_ID});
    print "$name\tsession\t$session_id\n" if defined $session_id && $session_id ne q{};
    next;
  }
  print "$name\t$ppid\tother\t-\t-\n";
}
`;
export const REMOTE_SUBAGENT_FACTS_COMMAND = `if command -v perl >/dev/null 2>&1; then exec perl -e '${REMOTE_SUBAGENT_FACTS_PERL_PROGRAM}'; else echo ${REMOTE_SUBAGENT_FACTS_PERL_MISSING_MARKER}; fi`;
export const REMOTE_METRICS_COMMAND = `cat /proc/meminfo; echo '${REMOTE_METRICS_SEPARATOR}'; grep '^cpu ' /proc/stat; sleep 0.4; grep '^cpu ' /proc/stat; echo '${REMOTE_METRICS_SEPARATOR}'; cat /proc/loadavg; echo '${REMOTE_METRICS_SEPARATOR}'; stat -f -c '%b %f %a' /; echo '${REMOTE_METRICS_SEPARATOR}'; grep '^procs_blocked ' /proc/stat; echo '${REMOTE_METRICS_SEPARATOR}'; cat "\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/cpu-runqueue.state" 2>/dev/null; echo '${REMOTE_METRICS_SEPARATOR}'; cat /proc/pressure/io 2>/dev/null; echo '${REMOTE_METRICS_SEPARATOR}'; hostname; echo '${REMOTE_METRICS_SEPARATOR}'; cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/aiagents.slice/cpu.stat 2>/dev/null; echo '${REMOTE_METRICS_SEPARATOR}'; nproc --all`;

export type RemoteMachineMetrics = {
  memPct: number;
  cpuPct: number;
  diskPct: number;
  diskWaitProcessCount: number;
  swapUsedPercent: number | null;
  load: [number, number, number];
  hostname: string | null;
  workerCpuUserUsec: number | null;
  logicalCpuCount: number | null;
  runqueue: ReturnType<typeof parseCpuRunqueueStateLine>;
  ioPressureSome60: number | null;
};

export type RemoteSubagentCounts = {
  claudeByIssueUrl: Record<string, number>;
  codexByIssueUrl: Record<string, number>;
  ownerlessCodexCount?: number;
};

const parseRemoteMetricsOutputSections = (stdout: string): string[] => {
  const sections = stdout.split(/^(?:#TDPM-SEP)\s*$/m);
  if (sections.length !== 10)
    throw new Error('remote metrics sections are malformed');
  return sections;
};

export const parseRemoteMetricsOutput = (
  stdout: string,
): RemoteMachineMetrics => {
  const sections = parseRemoteMetricsOutputSections(stdout);
  const cpuLines = sections[1]
    .split('\n')
    .filter((line) => line.startsWith('cpu '));
  if (cpuLines.length !== 2)
    throw new Error('remote cpu samples are malformed');
  const stat = sections[3].trim().split(/\s+/).map(Number);
  if (stat.length !== 3 || stat.some((value) => !Number.isFinite(value)))
    throw new Error('remote disk sample is malformed');
  const load = parseLoadAverages(sections[2]);
  const diskWaitProcessCount = parseDiskWaitProcessCount(sections[4]);
  return {
    memPct: parseMemoryUsedPercent(sections[0]),
    cpuPct: cpuUsedPercentFromSamples(
      parseCpuSample(cpuLines[0]),
      parseCpuSample(cpuLines[1]),
    ),
    diskPct: parseDiskUsedPercent(stat[0], stat[1], stat[2]),
    diskWaitProcessCount,
    swapUsedPercent: parseSwapUsedPercent(sections[0]),
    load: [load.oneMinute, load.fiveMinute, load.fifteenMinute],
    hostname: sections[7].trim() || null,
    workerCpuUserUsec: parseCgroupUserUsec(sections[8]),
    logicalCpuCount: Number.isInteger(Number(sections[9].trim()))
      ? Number(sections[9].trim())
      : null,
    runqueue: parseCpuRunqueueStateLine(sections[5]),
    ioPressureSome60: parseIoPressureSome60(sections[6]),
  };
};

const countUnfinishedFromEncodedMetadata = (
  encodedFiles: string[],
): number | null => {
  let count = 0;
  for (const encoded of encodedFiles) {
    if (encoded === '!') return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    } catch {
      return null;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
      return null;
    if (!('finished' in parsed) || parsed.finished !== true) count += 1;
  }
  return count;
};

const WORKER_ISSUE_URL_FIELD_PATTERN = /^https:\/\/\S+$/;
const PROCESS_KIND_FIELD_VALUES: readonly ProcessKind[] = [
  'claude-worker',
  'codex-launcher',
  'other',
];
const isProcessKindField = (value: string | undefined): value is ProcessKind =>
  PROCESS_KIND_FIELD_VALUES.some((kindValue) => kindValue === value);

type RemoteSubagentRow = {
  sessionId: string;
  agentId: string;
  encoded: string;
  timestampText: string;
  transcriptPresent: boolean | null;
};

type RemoteEvidenceRow = {
  sessionId: string;
  kind: 'tool' | 'note';
  id: string;
};

type RemoteFactsDetails = {
  startedAtMsByPid: Map<number, number>;
  sessionIdsByPid: Map<number, string[]>;
  subagentRowsByPid: Map<number, RemoteSubagentRow[]>;
  evidenceRowsByPid: Map<number, RemoteEvidenceRow[]>;
  legacyMetadataByPid: Map<number, string[]>;
  unreadablePids: Set<number>;
};

const malformedRemoteFacts = (): Error =>
  new Error('remote subagent facts are malformed');

const pidOfField = (value: string | undefined): number => {
  if (value === undefined || !/^\d+$/.test(value)) throw malformedRemoteFacts();
  return Number(value);
};

const appendTo = <T>(map: Map<number, T[]>, pid: number, item: T): void => {
  const list = map.get(pid) ?? [];
  list.push(item);
  map.set(pid, list);
};

const parseEncodedSubagentMetadata = (
  encoded: string,
): Pick<
  SubagentRecord,
  'finished' | 'requestShape' | 'toolUseId' | 'parentAgentId'
> | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  return {
    finished: parsed.finished === true,
    requestShape:
      parsed.requestShape === 'background'
        ? 'background'
        : parsed.requestShape === 'foreground'
          ? 'foreground'
          : null,
    toolUseId: typeof parsed.toolUseId === 'string' ? parsed.toolUseId : null,
    parentAgentId:
      typeof parsed.parentAgentId === 'string' ? parsed.parentAgentId : null,
  };
};

const parseTimestampMs = (text: string): number | null => {
  if (text === '' || text === '-') return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : ms;
};

const workerSessionsOf = (
  sessionIds: string[],
  details: RemoteFactsDetails,
  pid: number,
): WorkerSubagentSession[] | null => {
  const subagentRows = details.subagentRowsByPid.get(pid) ?? [];
  const evidenceRows = details.evidenceRowsByPid.get(pid) ?? [];
  const sessions: WorkerSubagentSession[] = [];
  for (const sessionId of sessionIds) {
    const subagents: SubagentRecord[] = [];
    for (const row of subagentRows) {
      if (row.sessionId !== sessionId) continue;
      const metadata = parseEncodedSubagentMetadata(row.encoded);
      if (metadata === null) return null;
      if (metadata.finished) {
        subagents.push({
          ...metadata,
          agentId: row.agentId,
          startedAtMs: null,
        });
        continue;
      }
      if (row.transcriptPresent === null) return null;
      if (!row.transcriptPresent) continue;
      subagents.push({
        ...metadata,
        agentId: row.agentId,
        startedAtMs: parseTimestampMs(row.timestampText),
      });
    }
    const sessionEvidence = evidenceRows.filter(
      (row) => row.sessionId === sessionId,
    );
    sessions.push({
      sessionId,
      subagents,
      evidence: {
        toolResultIds: new Set(
          sessionEvidence
            .filter((row) => row.kind === 'tool')
            .map((row) => row.id),
        ),
        notificationIds: new Set(
          sessionEvidence
            .filter((row) => row.kind === 'note')
            .map((row) => row.id),
        ),
      },
    });
  }
  return sessions;
};

export const parseRemoteSubagentFactsOutput = (
  stdout: string,
): {
  subagentCounts: RemoteSubagentCounts;
  unreadableWorkerPids: number[];
  unmeasuredIssueUrls: string[];
} => {
  if (stdout.trim() === REMOTE_SUBAGENT_FACTS_PERL_MISSING_MARKER)
    throw new Error('perl not found on the worker');
  const processRows: ProcessFact[] = [];
  const details: RemoteFactsDetails = {
    startedAtMsByPid: new Map(),
    sessionIdsByPid: new Map(),
    subagentRowsByPid: new Map(),
    evidenceRowsByPid: new Map(),
    legacyMetadataByPid: new Map(),
    unreadablePids: new Set(),
  };
  for (const line of stdout.trim().split('\n').filter(Boolean)) {
    const fields = line.split('\t');
    if (/^\d+$/.test(fields[1] ?? '')) {
      const [pidText, ppidText, kind, issueUrl, unfinished] = fields;
      if (
        fields.length !== 5 ||
        !/^\d+$/.test(pidText ?? '') ||
        !/^\d+$/.test(ppidText ?? '') ||
        !isProcessKindField(kind) ||
        issueUrl === undefined ||
        unfinished !== '-'
      )
        throw malformedRemoteFacts();
      if (
        kind === 'claude-worker'
          ? !WORKER_ISSUE_URL_FIELD_PATTERN.test(issueUrl)
          : issueUrl !== '-'
      )
        throw malformedRemoteFacts();
      processRows.push({
        pid: Number(pidText),
        ppid: Number(ppidText),
        kind,
        workerKey: issueUrl === '-' ? null : issueUrl,
        sessionIds: [],
        unfinishedClaudeSubagentCount: null,
      });
      continue;
    }
    const pid = pidOfField(fields[0]);
    const keyword = fields[1];
    const sessionId = fields[2];
    if (keyword === 'meta' && fields.length === 3) {
      appendTo(details.legacyMetadataByPid, pid, fields[2] ?? '');
    } else if (
      keyword === 'started' &&
      fields.length === 3 &&
      /^\d+$/.test(sessionId ?? '')
    ) {
      details.startedAtMsByPid.set(pid, Number(sessionId));
    } else if (
      keyword === 'session' &&
      fields.length === 3 &&
      (sessionId ?? '') !== ''
    ) {
      appendTo(details.sessionIdsByPid, pid, sessionId ?? '');
    } else if (keyword === 'unreadable' && fields.length === 2) {
      details.unreadablePids.add(pid);
    } else if (keyword === 'subagent' && fields.length === 7) {
      const [, , , agentId, encoded, timestampText, present] = fields;
      if (
        !sessionId ||
        !agentId ||
        encoded === undefined ||
        timestampText === undefined ||
        !['-', '0', '1'].includes(present ?? '')
      )
        throw malformedRemoteFacts();
      appendTo(details.subagentRowsByPid, pid, {
        sessionId,
        agentId,
        encoded,
        timestampText,
        transcriptPresent: present === '-' ? null : present === '1',
      });
    } else if (keyword === 'evidence' && fields.length === 5) {
      const kind =
        fields[3] === 'tool' ? 'tool' : fields[3] === 'note' ? 'note' : null;
      const id = fields[4];
      if (kind === null || !sessionId || !id) throw malformedRemoteFacts();
      appendTo(details.evidenceRowsByPid, pid, { sessionId, kind, id });
    } else {
      throw malformedRemoteFacts();
    }
  }
  const kindByPid = new Map(processRows.map((row) => [row.pid, row.kind]));
  const requireKind = (pid: number, allowed: ProcessKind[]): void => {
    const kind = kindByPid.get(pid);
    if (kind === undefined || !allowed.includes(kind))
      throw malformedRemoteFacts();
  };
  for (const pid of [
    ...details.legacyMetadataByPid.keys(),
    ...details.unreadablePids,
    ...details.subagentRowsByPid.keys(),
    ...details.evidenceRowsByPid.keys(),
  ])
    requireKind(pid, ['claude-worker']);
  for (const pid of [
    ...details.startedAtMsByPid.keys(),
    ...details.sessionIdsByPid.keys(),
  ])
    requireKind(pid, ['claude-worker', 'codex-launcher']);
  for (const [pid, rows] of details.subagentRowsByPid) {
    const sessions = details.sessionIdsByPid.get(pid) ?? [];
    if (rows.some((row) => !sessions.includes(row.sessionId)))
      throw malformedRemoteFacts();
  }
  const facts: ProcessFact[] = processRows.map((row): ProcessFact => {
    const startedAtMs = details.startedAtMsByPid.get(row.pid) ?? null;
    const sessionIds = details.sessionIdsByPid.get(row.pid) ?? [];
    if (row.kind === 'codex-launcher')
      return { ...row, startedAtMs, sessionIds };
    if (row.kind !== 'claude-worker') return row;
    if (details.unreadablePids.has(row.pid))
      return {
        ...row,
        startedAtMs,
        sessionIds,
        unfinishedClaudeSubagentCount: null,
      };
    if (!details.startedAtMsByPid.has(row.pid))
      return {
        ...row,
        unfinishedClaudeSubagentCount: countUnfinishedFromEncodedMetadata(
          details.legacyMetadataByPid.get(row.pid) ?? [],
        ),
      };
    const claudeSessions = workerSessionsOf(sessionIds, details, row.pid);
    if (claudeSessions === null)
      return {
        ...row,
        startedAtMs,
        sessionIds,
        unfinishedClaudeSubagentCount: null,
      };
    return {
      ...row,
      startedAtMs,
      sessionIds,
      claudeSessions,
      unfinishedClaudeSubagentCount: null,
    };
  });
  const counts = countRunningSubagentsByWorkerKey(facts);
  return {
    subagentCounts: {
      claudeByIssueUrl: Object.fromEntries(counts.claudeByWorkerKey),
      codexByIssueUrl: Object.fromEntries(counts.codexByWorkerKey),
      ownerlessCodexCount: counts.unattributedCodexPids.length,
    },
    unreadableWorkerPids: counts.unreadableWorkerPids,
    unmeasuredIssueUrls: counts.unmeasuredWorkerKeys,
  };
};

export const buildSshInvocation = (
  host: WorkerHost,
  command: string,
  controlSocketPath: string | null = null,
): SshInvocation => ({
  file: 'ssh',
  args: [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=5',
    ...(controlSocketPath === null
      ? []
      : [
          '-o',
          'ControlMaster=auto',
          '-o',
          'ControlPersist=600',
          '-o',
          `ControlPath=${controlSocketPath}`,
          '-o',
          'ServerAliveInterval=4',
          '-o',
          'ServerAliveCountMax=2',
        ]),
    '-p',
    String(host.port),
    `${host.user}@${host.address}`,
    command,
  ],
});

export type RemoteCommandRunner = (
  invocation: SshInvocation,
  timeoutMs: number,
  reportWarning?: (stderr: string) => void,
) => Promise<string>;

export const REMOTE_COMMAND_MAX_OUTPUT_BYTES = 1024 * 1024;

export const describeRemoteCommandFailure = (
  failure: { code?: unknown; killed?: boolean; signal?: unknown },
  stderr: string,
  timeoutMs: number,
): string => {
  let reason: string;
  if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    reason = 'output over 1 MB';
  } else if (failure.killed === true) {
    reason = `exceeded the ${timeoutMs / 1000} s timeout`;
  } else if (typeof failure.code === 'number') {
    reason = `non-zero exit code ${failure.code}`;
  } else if (typeof failure.signal === 'string') {
    reason = `terminated by signal ${failure.signal}`;
  } else {
    reason = `could not run the command: ${String(failure.code)}`;
  }
  const detail = stderr.trim();
  return detail === '' ? reason : `${reason}; stderr: ${detail}`;
};

export const defaultRemoteCommandRunner: RemoteCommandRunner = (
  invocation,
  timeoutMs,
  reportWarning,
) =>
  new Promise((resolve, reject) => {
    execFile(
      invocation.file,
      invocation.args,
      { timeout: timeoutMs, maxBuffer: REMOTE_COMMAND_MAX_OUTPUT_BYTES },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new Error(describeRemoteCommandFailure(error, stderr, timeoutMs)),
          );
          return;
        }
        const warning = stderr.trim();
        if (warning !== '') reportWarning?.(warning);
        resolve(stdout);
      },
    );
  });

export const REMOTE_COMMAND_TIMEOUT_MS = 15000;
export const REMOTE_SUBAGENT_FACTS_TIMEOUT_MS = 30000;
export const REMOTE_MACHINE_STATUS_FILE_NAME = 'remote-machine-status.json';
export type RemoteMachineStatusEntry = {
  name: string;
  reachable: boolean;
  memPct: number | null;
  cpuPct: number | null;
  diskPct: number | null;
  diskWaitProcessCount: number | null;
  swapUsedPercent: number | null;
  load: [number, number, number] | null;
  capturedAt: string | null;
  hostname?: string | null;
  runqueue?: ReturnType<typeof parseCpuRunqueueStateLine>;
  ioPressureSome60?: number | null;
  subagentCounts?: {
    claudeByIssueUrl: Record<string, number>;
    codexByIssueUrl: Record<string, number>;
    ownerlessCodexCount?: number;
  } | null;
  unmeasuredClaudeIssueUrls?: string[];
  workerCpuPct?: number | null;
  workerCpuSample?: WorkerCpuSample | null;
  workerToolCallCount?: number | null;
};
export type RemoteMachineStatusFile = {
  capturedAt: string;
  machines: RemoteMachineStatusEntry[];
};

const writeJsonAtomically = (
  outputPath: string,
  content: string,
  reportError?: (message: string) => void,
): void => {
  const temporaryPath = `${outputPath}.${process.pid}.${crypto.randomBytes(16).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, content);
    fs.renameSync(temporaryPath, outputPath);
  } catch (error) {
    try {
      fs.rmSync(temporaryPath, { force: true });
    } catch (cleanupError) {
      const message =
        cleanupError instanceof Error
          ? cleanupError.message
          : String(cleanupError);
      reportError?.(
        `could not remove temporary remote machine status file: ${message}`,
      );
    }
    throw error;
  }
};

const isRemoteMachineStatusEntry = (
  value: unknown,
): value is RemoteMachineStatusEntry =>
  isRecord(value) &&
  typeof value.name === 'string' &&
  typeof value.reachable === 'boolean' &&
  (value.capturedAt === null || typeof value.capturedAt === 'string') &&
  (value.memPct === null || typeof value.memPct === 'number');

const readRemoteMachineStatusFile = (
  outputPath: string,
  capturedAt: string,
  reportError: (message: string) => void,
): RemoteMachineStatusFile | null => {
  let content: string;
  try {
    content = fs.readFileSync(outputPath, 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return { capturedAt, machines: [] };
    }
    reportError(
      `Could not read remote machine status file ${outputPath}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(content);
    if (isRecord(parsed) && Array.isArray(parsed.machines)) {
      return {
        capturedAt:
          typeof parsed.capturedAt === 'string'
            ? parsed.capturedAt
            : capturedAt,
        machines: parsed.machines.filter(isRemoteMachineStatusEntry),
      };
    }
  } catch {
    reportError(`Could not parse remote machine status file ${outputPath}`);
    return { capturedAt, machines: [] };
  }
  reportError(`Could not parse remote machine status file ${outputPath}`);
  return { capturedAt, machines: [] };
};

const markRemoteMachineFailed = (
  previous: RemoteMachineStatusEntry,
): RemoteMachineStatusEntry => ({
  ...previous,
  reachable: false,
  subagentCounts: null,
  unmeasuredClaudeIssueUrls: [],
});

export const writeRemoteMachineStatus = async (params: {
  dashboardDataDir: string | null | undefined;
  workerHostsPath: string | null | undefined;
  readFile?: (path: string) => string;
  runRemoteCommand?: RemoteCommandRunner;
  now?: Date;
  reportError?: (message: string) => void;
  workerLogDirectory?: string;
  sshControlSocketDirectory?: string;
}): Promise<void> => {
  if (!params.dashboardDataDir) return;
  const dashboardDataDir = params.dashboardDataDir;
  const reportError =
    params.reportError ?? ((message: string) => console.error(message));
  const outputPath = path.join(
    params.dashboardDataDir,
    REMOTE_MACHINE_STATUS_FILE_NAME,
  );
  if (!params.workerHostsPath) {
    try {
      fs.unlinkSync(outputPath);
    } catch (error) {
      if (!(isRecord(error) && error.code === 'ENOENT')) {
        throw error;
      }
    }
    return;
  }
  const readFile =
    params.readFile ??
    ((filePath: string) => fs.readFileSync(filePath, 'utf8'));
  const capturedAt = (params.now ?? new Date()).toISOString();
  let hosts: WorkerHost[];
  try {
    hosts = parseWorkerHostsYaml(readFile(params.workerHostsPath));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    reportError(`could not read or parse worker hosts: ${message}`);
    fs.mkdirSync(params.dashboardDataDir, { recursive: true });
    await withExclusiveFileLock(
      path.join(params.dashboardDataDir, 'remote-machine-status.lock'),
      async () => {
        const previous = readRemoteMachineStatusFile(
          outputPath,
          capturedAt,
          reportError,
        );
        if (previous === null) return;
        writeJsonAtomically(
          outputPath,
          JSON.stringify({
            capturedAt,
            machines: previous.machines.map(markRemoteMachineFailed),
          }),
          reportError,
        );
      },
    );
    return;
  }
  const runRemoteCommand =
    params.runRemoteCommand ?? defaultRemoteCommandRunner;
  const sshControlSocket = new SshControlSocket(
    params.sshControlSocketDirectory ??
      path.join(os.tmpdir(), `tdpm-ssh-${process.getuid?.() ?? 0}`),
    runRemoteCommand,
    buildSshInvocation,
    reportError,
  );
  fs.mkdirSync(params.dashboardDataDir, { recursive: true });
  const workerToolCallCounts = await readWorkerToolCallCounts({
    logDirectory:
      params.workerLogDirectory ?? path.join(os.homedir(), 'logs-aw'),
    stateFilePath: path.join(dashboardDataDir, 'worker-tool-call-state.json'),
    nowMs: (params.now ?? new Date()).getTime(),
    reportError,
  });
  type MeasuredRemoteMachine = {
    entry: RemoteMachineStatusEntry;
    attemptStartedAtMs: number;
  };
  const machines: MeasuredRemoteMachine[] = [];
  for (const host of hosts) {
    const attemptStartedAtMs = (params.now ?? new Date()).getTime();
    let controlSocketPath = sshControlSocket.controlSocketPathForHost(host);
    let metrics: RemoteMachineMetrics;
    try {
      const metricsResult = await sshControlSocket.run(
        host,
        REMOTE_METRICS_COMMAND,
        REMOTE_COMMAND_TIMEOUT_MS,
        controlSocketPath,
      );
      controlSocketPath = metricsResult.controlSocketPath;
      metrics = parseRemoteMetricsOutput(metricsResult.output);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      reportError(
        `remote machine ${host.name} could not be measured: ${message}`,
      );
      machines.push({
        entry: {
          name: host.name,
          reachable: false,
          memPct: null,
          cpuPct: null,
          diskPct: null,
          diskWaitProcessCount: null,
          swapUsedPercent: null,
          load: null,
          subagentCounts: null,
          unmeasuredClaudeIssueUrls: [],
          capturedAt: null,
          hostname: null,
          runqueue: null,
          ioPressureSome60: null,
          workerCpuPct: null,
          workerCpuSample: null,
          workerToolCallCount: null,
        },
        attemptStartedAtMs,
      });
      continue;
    }
    const {
      workerCpuUserUsec,
      logicalCpuCount,
      memPct,
      cpuPct,
      diskPct,
      diskWaitProcessCount,
      swapUsedPercent,
      load,
      hostname,
      runqueue,
      ioPressureSome60,
    } = metrics;
    const machineCapturedAt = (params.now ?? new Date()).toISOString();
    let subagentCounts: RemoteSubagentCounts | null = null;
    let unmeasuredClaudeIssueUrls: string[] = [];
    try {
      const factsResult = await sshControlSocket.run(
        host,
        REMOTE_SUBAGENT_FACTS_COMMAND,
        REMOTE_SUBAGENT_FACTS_TIMEOUT_MS,
        controlSocketPath,
      );
      controlSocketPath = factsResult.controlSocketPath;
      const measured = parseRemoteSubagentFactsOutput(factsResult.output);
      for (const pid of measured.unreadableWorkerPids) {
        reportError(
          `remote machine ${host.name} has unreadable Claude worker subagent count for pid ${pid}`,
        );
      }
      subagentCounts = measured.subagentCounts;
      unmeasuredClaudeIssueUrls = measured.unmeasuredIssueUrls;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      reportError(
        `remote machine ${host.name} subagent counts could not be measured: ${message}`,
      );
    }
    machines.push({
      entry: {
        name: host.name,
        reachable: true,
        memPct,
        cpuPct,
        diskPct,
        diskWaitProcessCount,
        swapUsedPercent,
        load,
        subagentCounts,
        unmeasuredClaudeIssueUrls,
        capturedAt: machineCapturedAt,
        hostname,
        runqueue,
        ioPressureSome60,
        workerCpuPct: null,
        workerCpuSample:
          workerCpuUserUsec === null || logicalCpuCount === null
            ? null
            : {
                userUsec: workerCpuUserUsec,
                capturedAtMs: Date.parse(machineCapturedAt),
                logicalCpuCount,
              },
        workerToolCallCount: workerToolCallCountForHostname(
          workerToolCallCounts,
          hostname,
        ),
      },
      attemptStartedAtMs,
    });
  }
  fs.mkdirSync(params.dashboardDataDir, { recursive: true });
  await withExclusiveFileLock(
    path.join(params.dashboardDataDir, 'remote-machine-status.lock'),
    async () => {
      const previous = readRemoteMachineStatusFile(
        outputPath,
        capturedAt,
        reportError,
      );
      if (previous === null) return;
      const merged: RemoteMachineStatusEntry[] = machines.map((measured) => {
        const old = previous.machines.find(
          (entry) => entry.name === measured.entry.name,
        );
        if (
          old !== undefined &&
          old.reachable &&
          old.capturedAt !== null &&
          Date.parse(old.capturedAt) >= measured.attemptStartedAtMs
        ) {
          return old;
        }
        if (
          !measured.entry.reachable &&
          old !== undefined &&
          old.memPct !== null
        ) {
          return markRemoteMachineFailed(old);
        }
        if (measured.entry.reachable) {
          const worker = measureWorkerCpu(
            old === undefined
              ? { percent: null, sample: null }
              : parseWorkerCpuMeasurement(old),
            measured.entry.workerCpuSample ?? null,
          );
          return {
            ...measured.entry,
            workerCpuPct: worker.percent,
            workerCpuSample: worker.sample,
          };
        }
        return measured.entry;
      });
      writeJsonAtomically(
        outputPath,
        JSON.stringify({ capturedAt, machines: merged }),
        reportError,
      );
    },
  );
};
