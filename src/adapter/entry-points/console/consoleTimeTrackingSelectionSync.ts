import * as https from 'https';
import type { ConsoleTimeTrackingSelectionConfig } from '../cli/projectConfig';
import {
  consoleTimeTrackingSelectionApply,
  type ConsoleTimeTrackingSelection,
} from '../../../domain/usecases/ConsoleTimeTrackingSelectionApplyUseCase';
import {
  readConsoleTimeTrackingSelectionState,
  readConsoleTimerSettings,
  writeConsoleTimeTrackingSelectionState,
  writeConsoleTimerSettings,
} from './consoleProjectTimerStore';

const SELECTION_SYNC_INTERVAL_MS = 60_000;
const SELECTION_SYNC_REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_REDIRECTS = 5;

type ExternalSelectionResponse = {
  result: 'ok' | 'ng';
  message?: unknown;
  selection: ConsoleTimeTrackingSelection | null;
  projects?: unknown;
};

type ExternalSelectionFetchResult =
  | { kind: 'success'; response: ExternalSelectionResponse }
  | { kind: 'failure'; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const parseSelection = (
  value: unknown,
): ConsoleTimeTrackingSelection | null | undefined => {
  if (value === null) {
    return null;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  if (
    typeof value.project !== 'string' ||
    (value.activity !== 'work' && value.activity !== 'meeting') ||
    typeof value.since !== 'string'
  ) {
    return undefined;
  }
  return {
    project: value.project,
    activity: value.activity,
    since: value.since,
  };
};

export const parseExternalSelectionResponse = (
  value: unknown,
): ExternalSelectionResponse | null => {
  if (!isRecord(value)) {
    return null;
  }
  if (value.result !== 'ok' && value.result !== 'ng') {
    return null;
  }
  const selection = parseSelection(value.selection);
  const omittedSelectionIsAllowed =
    value.selection === undefined && value.result === 'ng';
  if (selection === undefined && !omittedSelectionIsAllowed) {
    return null;
  }
  return {
    result: value.result,
    ...(value.message === undefined ? {} : { message: value.message }),
    selection: selection ?? null,
    ...(value.projects === undefined ? {} : { projects: value.projects }),
  };
};

const selectionEquals = (
  first: ConsoleTimeTrackingSelection | null,
  second: ConsoleTimeTrackingSelection | null,
): boolean =>
  first === null
    ? second === null
    : second !== null &&
      first.project === second.project &&
      first.activity === second.activity &&
      first.since === second.since;

export const safeExternalMessage = (
  value: unknown,
  config: ConsoleTimeTrackingSelectionConfig,
): string => {
  const raw = typeof value === 'string' ? value : String(value);
  const requestUrl = (() => {
    try {
      const endpoint = new URL(config.endpointUrl);
      endpoint.searchParams.set('key', config.apiKey);
      endpoint.searchParams.set('client', 'tdpm-console');
      return endpoint.toString();
    } catch {
      return '';
    }
  })();
  const apiKeyVariants = [
    config.apiKey,
    encodeURIComponent(config.apiKey),
    new URLSearchParams({ key: config.apiKey }).toString().slice(4),
  ]
    .filter((variant) => variant.length > 0)
    .sort((first, second) => second.length - first.length);
  return [...apiKeyVariants, requestUrl, config.endpointUrl].reduce(
    (message, sensitiveValue) =>
      message.replaceAll(sensitiveValue, '[redacted]'),
    raw,
  );
};

export const fetchExternalSelection = (
  config: ConsoleTimeTrackingSelectionConfig,
): Promise<ExternalSelectionFetchResult> => {
  let endpoint: URL;
  try {
    endpoint = new URL(config.endpointUrl);
  } catch {
    return Promise.resolve({
      kind: 'failure',
      message: 'invalid endpoint URL',
    });
  }
  if (endpoint.protocol !== 'https:') {
    return Promise.resolve({
      kind: 'failure',
      message: 'endpoint is not HTTPS',
    });
  }
  endpoint.searchParams.set('key', config.apiKey);
  endpoint.searchParams.set('client', 'tdpm-console');

  const request = (
    url: URL,
    redirectCount: number,
  ): Promise<ExternalSelectionFetchResult> =>
    new Promise((resolve) => {
      const clientRequest = https.get(url, (response) => {
        const chunks: Buffer[] = [];
        let byteLength = 0;
        response.on('data', (chunk: Buffer | string) => {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          byteLength += buffer.length;
          if (byteLength <= MAX_RESPONSE_BYTES) {
            chunks.push(buffer);
          }
        });
        response.on('end', () => {
          const statusCode = response.statusCode ?? 0;
          const isRedirect = [301, 302, 303, 307, 308].includes(statusCode);
          if (isRedirect) {
            if (redirectCount >= MAX_REDIRECTS) {
              resolve({ kind: 'failure', message: 'too many redirects' });
              return;
            }
            const location = response.headers.location;
            if (typeof location !== 'string' || location.length === 0) {
              resolve({
                kind: 'failure',
                message: 'redirect is missing Location',
              });
              return;
            }
            let redirectUrl: URL;
            try {
              redirectUrl = new URL(location, url);
            } catch {
              resolve({
                kind: 'failure',
                message: 'redirect Location is invalid',
              });
              return;
            }
            if (redirectUrl.protocol !== 'https:') {
              resolve({
                kind: 'failure',
                message: 'redirect location is not HTTPS',
              });
              return;
            }
            void request(redirectUrl, redirectCount + 1).then(resolve);
            return;
          }
          if (statusCode < 200 || statusCode >= 300) {
            resolve({ kind: 'failure', message: `HTTP ${statusCode}` });
            return;
          }
          if (byteLength > MAX_RESPONSE_BYTES) {
            resolve({ kind: 'failure', message: 'response is too large' });
            return;
          }
          try {
            const parsed: unknown = JSON.parse(
              Buffer.concat(chunks).toString(),
            );
            const parsedResponse = parseExternalSelectionResponse(parsed);
            resolve(
              parsedResponse === null
                ? { kind: 'failure', message: 'invalid response shape' }
                : { kind: 'success', response: parsedResponse },
            );
          } catch {
            resolve({ kind: 'failure', message: 'invalid JSON response' });
          }
        });
      });
      clientRequest.setTimeout(SELECTION_SYNC_REQUEST_TIMEOUT_MS, () => {
        clientRequest.destroy(new Error('request timed out'));
      });
      clientRequest.on('error', (error: Error) => {
        void error;
        resolve({ kind: 'failure', message: 'network error' });
      });
    });

  return request(endpoint, 0);
};

const runSelectionSync = async (input: {
  config: ConsoleTimeTrackingSelectionConfig;
  consoleDataOutputDir: string;
  configuredPjcodes: string[];
  now: () => Date;
}): Promise<void> => {
  const fetchResult = await fetchExternalSelection(input.config);
  if (fetchResult.kind === 'failure') {
    console.error(
      `Console time tracking selection sync failed: ${safeExternalMessage(fetchResult.message, input.config)}`,
    );
    return;
  }
  const externalResponse = fetchResult.response;
  if (externalResponse.result === 'ng') {
    console.error(
      `Console time tracking selection sync rejected: ${safeExternalMessage(externalResponse.message ?? 'no message', input.config)}`,
    );
    return;
  }
  const state = readConsoleTimeTrackingSelectionState(
    input.consoleDataOutputDir,
  );
  if (
    state !== null &&
    selectionEquals(state.selection, externalResponse.selection)
  ) {
    return;
  }
  const settings = readConsoleTimerSettings(input.consoleDataOutputDir) ?? {
    timerMode: false,
    projectMinutes: {},
  };
  const applied = consoleTimeTrackingSelectionApply({
    selection: externalResponse.selection,
    previousSelection: state?.selection ?? null,
    configuredPjcodes: input.configuredPjcodes,
    unchangedPjcodes: input.config.unchangedPjcodes,
    settings,
  });
  writeConsoleTimerSettings(input.consoleDataOutputDir, {
    timerMode: applied.timerMode,
    projectMinutes: applied.projectMinutes,
  });
  writeConsoleTimeTrackingSelectionState(input.consoleDataOutputDir, {
    selection: applied.lastAppliedSelection,
  });
  console.info(
    `Console time tracking selection applied at ${input.now().toISOString()}`,
  );
};

export const startConsoleTimeTrackingSelectionSync = (input: {
  config: ConsoleTimeTrackingSelectionConfig | undefined;
  consoleDataOutputDir: string | null;
  configuredPjcodes: () => string[];
}): (() => void) => {
  if (input.config === undefined || input.consoleDataOutputDir === null) {
    return () => undefined;
  }
  const selectionConfig = input.config;
  const syncInput = {
    config: selectionConfig,
    consoleDataOutputDir: input.consoleDataOutputDir,
    configuredPjcodes: input.configuredPjcodes(),
    now: () => new Date(),
  };
  const run = (): void => {
    syncInput.configuredPjcodes = input.configuredPjcodes();
    void runSelectionSync(syncInput).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `Console time tracking selection sync failed: ${safeExternalMessage(message, selectionConfig)}`,
      );
    });
  };
  run();
  const timer = setInterval(run, SELECTION_SYNC_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
};
