import type { StatusChangeNotifier } from '../../domain/usecases/adapter-interfaces/StatusChangeNotifier';

const CONSOLE_STATUS_CHANGE_PATH = '/api/statuschange';
const CONSOLE_ACCESS_TOKEN_HEADER = 'x-pv-token';
const NOTIFY_TIMEOUT_MILLISECONDS = 2000;

export type ConsoleFetchFunction = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export type HttpConsoleStatusChangeNotifierOptions = {
  fetchFunction?: ConsoleFetchFunction;
  timeoutMilliseconds?: number;
};

export type ConsoleStatusChangeSettings = {
  inTmuxConsoleBaseUrl?: string | null;
  inTmuxConsoleToken?: string | null;
};

const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : '';
  return `${error.name}: ${error.message}${cause}`;
};

export const noStatusChangeNotifier: StatusChangeNotifier = {
  notifyStatusChanged: async () => undefined,
};

export class HttpConsoleStatusChangeNotifier implements StatusChangeNotifier {
  private readonly fetchFunction: ConsoleFetchFunction;
  private readonly timeoutMilliseconds: number;

  constructor(
    private readonly settings: { baseUrl: string; accessToken: string },
    options: HttpConsoleStatusChangeNotifierOptions = {},
  ) {
    this.fetchFunction =
      options.fetchFunction ?? ((url, init) => fetch(url, init));
    this.timeoutMilliseconds =
      options.timeoutMilliseconds ?? NOTIFY_TIMEOUT_MILLISECONDS;
  }

  notifyStatusChanged = async (issueUrl: string): Promise<void> => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      this.timeoutMilliseconds,
    );
    timer.unref();
    try {
      const response = await this.fetchFunction(
        `${this.settings.baseUrl}${CONSOLE_STATUS_CHANGE_PATH}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [CONSOLE_ACCESS_TOKEN_HEADER]: this.settings.accessToken,
          },
          body: JSON.stringify({ urls: [issueUrl] }),
          signal: controller.signal,
        },
      );
      if (!response.ok) {
        console.error(
          `Console status-change notification was not accepted: HTTP ${response.status} for ${issueUrl}`,
        );
      }
    } catch (error) {
      console.error(
        `Console status-change notification failed for ${issueUrl}: ${describeError(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  };
}

export const createConsoleStatusChangeNotifier = (
  settings: ConsoleStatusChangeSettings,
  options: HttpConsoleStatusChangeNotifierOptions = {},
): StatusChangeNotifier => {
  const baseUrl = (settings.inTmuxConsoleBaseUrl ?? '').replace(/\/+$/, '');
  const accessToken = settings.inTmuxConsoleToken ?? '';
  if (baseUrl === '' || accessToken === '') {
    return noStatusChangeNotifier;
  }
  return new HttpConsoleStatusChangeNotifier({ baseUrl, accessToken }, options);
};
