export type ConsoleV2HttpRequest = {
  method: string;
  url: URL;
  headers: Readonly<Record<string, string | undefined>>;
  body?: string;
};

export type ConsoleV2HttpResponse =
  | { kind: 'json'; statusCode: number; body: unknown }
  | { kind: 'text'; statusCode: number; body: string }
  | {
      kind: 'eventStream';
      statusCode: 200;
      start: (
        write: (chunk: string) => void,
        signal: AbortSignal,
      ) => Promise<void>;
    };
