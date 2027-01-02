import { fstatSync, writeSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

export const STANDARD_STREAM_LOG_MAX_PENDING_BYTES = 4 * 1024 * 1024;
export const STANDARD_STREAM_LOG_STALL_TIMEOUT_MS = 1_000;
export const STANDARD_STREAM_LOG_FLUSH_TIMEOUT_MS = 60_000;

const STDOUT_FD = 1;
const STDERR_FD = 2;
const NEWLINE_BYTE = 10;
const COALESCE_MAX_BYTES = 256 * 1024;

const WRITTEN_SEQ_INDEX = 0;
const FINAL_MODE_INDEX = 1;
const RETRY_SLEEP_INDEX = 2;
const LOST_LINES_INDEX = 3;
const SHARED_INT32_COUNT = 4;

const WRITER_WORKER_SOURCE = [
  "const { parentPort, workerData } = require('node:worker_threads');",
  "const fs = require('node:fs');",
  'const state = new Int32Array(workerData.state);',
  'let lastWrittenSeq = 0;',
  'const countLines = (bytes) => {',
  '  let lines = 0;',
  '  for (const byte of bytes) {',
  '    if (byte === 10) lines += 1;',
  '  }',
  '  return Math.max(lines, 1);',
  '};',
  'const writeAll = (fd, bytes) => {',
  '  let offset = 0;',
  '  while (offset < bytes.length) {',
  '    try {',
  '      offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);',
  '    } catch (error) {',
  `      if (Atomics.load(state, ${FINAL_MODE_INDEX}) === 1) {`,
  `        Atomics.add(state, ${LOST_LINES_INDEX}, countLines(bytes.subarray(offset)));`,
  '        return;',
  '      }',
  `      Atomics.wait(state, ${RETRY_SLEEP_INDEX}, 0, 200);`,
  '    }',
  '  }',
  '};',
  "parentPort.on('message', (message) => {",
  '  if (message.seq <= lastWrittenSeq) return;',
  '  writeAll(message.fd, message.bytes);',
  '  lastWrittenSeq = message.seq;',
  `  Atomics.store(state, ${WRITTEN_SEQ_INDEX}, message.seq);`,
  `  Atomics.notify(state, ${WRITTEN_SEQ_INDEX});`,
  "  parentPort.postMessage({ type: 'ack', seq: message.seq });",
  '});',
].join('\n');

export type StandardStreamAsyncLogOptions = {
  maxPendingBytes: number;
  stallTimeoutMs: number;
  flushTimeoutMs: number;
};

export type StandardStreamAsyncLog = {
  write: (fd: number, bytes: Buffer) => void;
  flushSync: () => number;
};

type PendingLogItem = { fd: number; bytes: Buffer };
type PostedLogItem = PendingLogItem & { seq: number };

const countLogLines = (bytes: Buffer): number => {
  let lines = 0;
  for (const byte of bytes) {
    if (byte === NEWLINE_BYTE) lines += 1;
  }
  return Math.max(lines, 1);
};

const droppedLinesMessage = (droppedLines: number): Buffer =>
  Buffer.from(
    `github-issue-tower-defence-management: ${droppedLines} log lines were dropped while the log file was not writable\n`,
  );

const lostLinesMessage = (lostLines: number): Buffer =>
  Buffer.from(
    `github-issue-tower-defence-management: ${lostLines} log lines could not be written to the log file while the process was exiting\n`,
  );

const writeAllSync = (fd: number, bytes: Buffer): void => {
  let offset = 0;
  while (offset < bytes.length) {
    offset += writeSync(fd, bytes, offset, bytes.length - offset);
  }
};

const isAckMessage = (
  message: unknown,
): message is { type: 'ack'; seq: number } =>
  typeof message === 'object' &&
  message !== null &&
  'type' in message &&
  message.type === 'ack' &&
  'seq' in message &&
  typeof message.seq === 'number';

export const createStandardStreamAsyncLog = (
  options: StandardStreamAsyncLogOptions,
): StandardStreamAsyncLog => {
  const state = new Int32Array(
    new SharedArrayBuffer(SHARED_INT32_COUNT * Int32Array.BYTES_PER_ELEMENT),
  );
  const worker = new Worker(WRITER_WORKER_SOURCE, {
    eval: true,
    workerData: { state: state.buffer },
  });
  let postedCount = 0;
  let inFlight: PostedLogItem | null = null;
  let queue: PendingLogItem[] = [];
  let queuedBytes = 0;
  let droppedLines = 0;
  let stalledAtSeq: number | null = null;
  let failed = false;
  let closed = false;

  const writtenSeq = (): number => Atomics.load(state, WRITTEN_SEQ_INDEX);

  const writeDirectly = (fd: number, bytes: Buffer): void => {
    try {
      if (droppedLines > 0) {
        writeAllSync(fd, droppedLinesMessage(droppedLines));
        droppedLines = 0;
      }
      writeAllSync(fd, bytes);
    } catch {
      droppedLines += countLogLines(bytes);
    }
  };

  const postLogItem = (item: PendingLogItem): void => {
    postedCount += 1;
    const posted: PostedLogItem = { ...item, seq: postedCount };
    inFlight = posted;
    worker.postMessage(posted);
  };

  const releaseInFlight = (): void => {
    if (inFlight !== null && writtenSeq() >= inFlight.seq) {
      inFlight = null;
    }
  };

  const takeNextBatch = (): PendingLogItem | null => {
    const head = queue[0];
    if (head === undefined) return null;
    const parts: Buffer[] = [];
    let batchBytes = 0;
    let next = queue[0];
    while (next !== undefined && next.fd === head.fd) {
      if (
        parts.length > 0 &&
        batchBytes + next.bytes.length > COALESCE_MAX_BYTES
      ) {
        break;
      }
      queue.shift();
      queuedBytes -= next.bytes.length;
      parts.push(next.bytes);
      batchBytes += next.bytes.length;
      next = queue[0];
    }
    return { fd: head.fd, bytes: Buffer.concat(parts) };
  };

  const pump = (): void => {
    releaseInFlight();
    if (closed || failed || inFlight !== null) return;
    const head = queue[0];
    if (head === undefined) return;
    if (droppedLines > 0) {
      postLogItem({ fd: head.fd, bytes: droppedLinesMessage(droppedLines) });
      droppedLines = 0;
      return;
    }
    const batch = takeNextBatch();
    if (batch !== null) postLogItem(batch);
  };

  const dropOldestPending = (): void => {
    const oldest = queue.shift();
    if (oldest === undefined) return;
    queuedBytes -= oldest.bytes.length;
    droppedLines += countLogLines(oldest.bytes);
  };

  const makeRoom = (): void => {
    while (queuedBytes > options.maxPendingBytes && queue.length > 0) {
      releaseInFlight();
      if (inFlight === null) {
        pump();
        continue;
      }
      const observed = writtenSeq();
      if (stalledAtSeq === observed) {
        dropOldestPending();
        continue;
      }
      Atomics.wait(state, WRITTEN_SEQ_INDEX, observed, options.stallTimeoutMs);
      stalledAtSeq = writtenSeq() === observed ? observed : null;
    }
  };

  const handleWorkerFailure = (): void => {
    if (closed || failed) return;
    failed = true;
    const unwritten = inFlight === null ? [] : [inFlight];
    inFlight = null;
    const items = [...unwritten, ...queue];
    queue = [];
    queuedBytes = 0;
    for (const item of items) {
      writeDirectly(item.fd, item.bytes);
    }
  };

  worker.on('message', (message: unknown) => {
    if (!isAckMessage(message)) return;
    if (inFlight === null || inFlight.seq !== message.seq) return;
    inFlight = null;
    pump();
  });
  worker.on('error', handleWorkerFailure);
  worker.on('exit', handleWorkerFailure);
  worker.unref();

  const write = (fd: number, bytes: Buffer): void => {
    if (closed || failed) {
      writeDirectly(fd, bytes);
      return;
    }
    queue.push({ fd, bytes });
    queuedBytes += bytes.length;
    pump();
    makeRoom();
  };

  const flushSync = (): number => {
    if (closed) return 0;
    closed = true;
    if (failed) return 0;
    Atomics.store(state, FINAL_MODE_INDEX, 1);
    if (droppedLines > 0) {
      const markerFd = queue[0]?.fd ?? inFlight?.fd ?? STDERR_FD;
      postLogItem({ fd: markerFd, bytes: droppedLinesMessage(droppedLines) });
      droppedLines = 0;
    }
    for (let batch = takeNextBatch(); batch !== null; batch = takeNextBatch()) {
      postLogItem(batch);
    }
    const lastSeq = postedCount;
    const deadline = Date.now() + options.flushTimeoutMs;
    let written = writtenSeq();
    while (written < lastSeq) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      Atomics.wait(state, WRITTEN_SEQ_INDEX, written, remainingMs);
      written = writtenSeq();
    }
    void worker.terminate();
    return Atomics.load(state, LOST_LINES_INDEX);
  };

  return { write, flushSync };
};

export const isRegularFileDescriptor = (fd: number): boolean => {
  try {
    return fstatSync(fd).isFile();
  } catch {
    return false;
  }
};

type StreamWriteCallback = (error?: Error | null) => void;

const createAsyncLogWrite =
  (fd: number, log: StandardStreamAsyncLog) =>
  (
    chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | StreamWriteCallback,
    callback?: StreamWriteCallback,
  ): boolean => {
    const bytes =
      typeof chunk === 'string'
        ? Buffer.from(
            chunk,
            typeof encodingOrCallback === 'string'
              ? encodingOrCallback
              : 'utf8',
          )
        : Buffer.from(chunk);
    log.write(fd, bytes);
    const done =
      typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
    if (done !== undefined) {
      process.nextTick(done);
    }
    return true;
  };

const flushAndReportLostLines = (log: StandardStreamAsyncLog): void => {
  const lostLines = log.flushSync();
  if (lostLines === 0) return;
  try {
    writeAllSync(STDERR_FD, lostLinesMessage(lostLines));
  } catch {
    return;
  }
};

export const installStandardStreamAsyncLog = (
  options: Partial<StandardStreamAsyncLogOptions> = {},
): (() => void) => {
  const targets = [
    { stream: process.stdout, fd: STDOUT_FD },
    { stream: process.stderr, fd: STDERR_FD },
  ].filter(({ fd }) => isRegularFileDescriptor(fd));
  if (targets.length === 0) {
    return () => undefined;
  }
  const log = createStandardStreamAsyncLog({
    maxPendingBytes:
      options.maxPendingBytes ?? STANDARD_STREAM_LOG_MAX_PENDING_BYTES,
    stallTimeoutMs:
      options.stallTimeoutMs ?? STANDARD_STREAM_LOG_STALL_TIMEOUT_MS,
    flushTimeoutMs:
      options.flushTimeoutMs ?? STANDARD_STREAM_LOG_FLUSH_TIMEOUT_MS,
  });
  const originals = targets.map(({ stream }) => ({
    stream,
    write: stream.write.bind(stream),
  }));
  targets.forEach(({ stream, fd }) => {
    stream.write = createAsyncLogWrite(fd, log);
  });
  const flushOnExit = (): void => flushAndReportLostLines(log);
  process.on('beforeExit', flushOnExit);
  process.on('exit', flushOnExit);
  return (): void => {
    originals.forEach(({ stream, write }) => {
      stream.write = write;
    });
    process.off('beforeExit', flushOnExit);
    process.off('exit', flushOnExit);
    flushAndReportLostLines(log);
  };
};
