import { fstatSync, writeSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

export const STANDARD_STREAM_LOG_MAX_PENDING_BYTES = 4 * 1024 * 1024;
export const STANDARD_STREAM_LOG_FLUSH_TIMEOUT_MS = 60_000;

const STDOUT_FD = 1;
const STDERR_FD = 2;
const NEWLINE_BYTE = 10;

const FLUSHED_SEQ_INDEX = 0;
const FINAL_MODE_INDEX = 1;
const RETRY_SLEEP_INDEX = 2;
const SHARED_INT32_COUNT = 3;

const WRITER_WORKER_SOURCE = [
  "const { parentPort, workerData } = require('node:worker_threads');",
  "const fs = require('node:fs');",
  'const state = new Int32Array(workerData.state);',
  'let lastWrittenSeq = 0;',
  'const writeAll = (fd, bytes) => {',
  '  let offset = 0;',
  '  while (offset < bytes.length) {',
  '    try {',
  '      offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);',
  '    } catch (error) {',
  `      if (Atomics.load(state, ${FINAL_MODE_INDEX}) === 1) return;`,
  `      Atomics.wait(state, ${RETRY_SLEEP_INDEX}, 0, 200);`,
  '    }',
  '  }',
  '};',
  'parentPort.on("message", (message) => {',
  "  if (message.type === 'flush') {",
  `    Atomics.store(state, ${FLUSHED_SEQ_INDEX}, message.seq);`,
  `    Atomics.notify(state, ${FLUSHED_SEQ_INDEX});`,
  '    return;',
  '  }',
  '  if (message.seq <= lastWrittenSeq) return;',
  '  writeAll(message.fd, message.bytes);',
  '  lastWrittenSeq = message.seq;',
  "  parentPort.postMessage({ type: 'ack', seq: message.seq });",
  '});',
].join('\n');

export type StandardStreamAsyncLogOptions = {
  maxPendingBytes: number;
  flushTimeoutMs: number;
};

export type StandardStreamAsyncLog = {
  write: (fd: number, bytes: Buffer) => void;
  flushSync: () => void;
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
  let failed = false;
  let closed = false;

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

  const pump = (): void => {
    if (closed || failed || inFlight !== null) return;
    const head = queue[0];
    if (head === undefined) return;
    if (droppedLines > 0) {
      postLogItem({ fd: head.fd, bytes: droppedLinesMessage(droppedLines) });
      droppedLines = 0;
      return;
    }
    queue.shift();
    queuedBytes -= head.bytes.length;
    postLogItem(head);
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
    while (queuedBytes > options.maxPendingBytes && queue.length > 0) {
      const oldest = queue.shift();
      if (oldest === undefined) break;
      queuedBytes -= oldest.bytes.length;
      droppedLines += countLogLines(oldest.bytes);
    }
    pump();
  };

  const flushSync = (): void => {
    if (closed) return;
    closed = true;
    if (failed) return;
    Atomics.store(state, FINAL_MODE_INDEX, 1);
    if (inFlight !== null) {
      worker.postMessage(inFlight);
    }
    if (droppedLines > 0) {
      const markerFd = queue[0]?.fd ?? inFlight?.fd ?? STDERR_FD;
      postLogItem({ fd: markerFd, bytes: droppedLinesMessage(droppedLines) });
      droppedLines = 0;
    }
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      queuedBytes -= item.bytes.length;
      postLogItem(item);
    }
    const lastSeq = postedCount;
    worker.postMessage({ type: 'flush', seq: lastSeq });
    const deadline = Date.now() + options.flushTimeoutMs;
    let flushed = Atomics.load(state, FLUSHED_SEQ_INDEX);
    while (flushed < lastSeq) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      Atomics.wait(state, FLUSHED_SEQ_INDEX, flushed, remainingMs);
      flushed = Atomics.load(state, FLUSHED_SEQ_INDEX);
    }
    void worker.terminate();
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
  const flushOnExit = (): void => log.flushSync();
  process.on('beforeExit', flushOnExit);
  process.on('exit', flushOnExit);
  return (): void => {
    originals.forEach(({ stream, write }) => {
      stream.write = write;
    });
    process.off('beforeExit', flushOnExit);
    process.off('exit', flushOnExit);
    log.flushSync();
  };
};
