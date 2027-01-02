export const GITHUB_USER_ASSET_UPLOAD_ENDPOINT =
  'https://uploads.github.com/user-attachments/assets';
export const GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES = 10 * 1024 * 1024;
export const GITHUB_USER_ASSET_VIDEO_LIMIT_BYTES = 100 * 1024 * 1024;

export interface GithubUserAssetHttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: Uint8Array;
}

export interface GithubUserAssetHttpResponse {
  status: number;
  headers: Record<string, string>;
  bodyText: string;
}

export type GithubUserAssetHttpSend = (
  request: GithubUserAssetHttpRequest,
) => Promise<GithubUserAssetHttpResponse>;

export interface GithubRepositoryIdStore {
  load(repositoryKey: string): Promise<number | null>;
  save(repositoryKey: string, repositoryId: number): Promise<void>;
}

export interface GithubUserAssetUploadRequest {
  issueOrPullRequestUrl: string;
  token: string;
  fileName: string;
  contentType: string;
  content: Uint8Array;
}

export type GithubUserAssetUploadOutcome =
  | { status: 'uploaded'; assetUrl: string; retryNotBeforeEpochMs?: never }
  | {
      status: 'unavailable';
      reason: string;
      retryNotBeforeEpochMs: number | null;
    };

export interface GithubUserAssetUploadPort {
  upload(
    request: GithubUserAssetUploadRequest,
  ): Promise<GithubUserAssetUploadOutcome>;
}

type GithubUserAssetKind = 'image' | 'video';

const CONTENT_TYPES: Record<
  string,
  { contentType: string; kind: GithubUserAssetKind }
> = {
  '.png': { contentType: 'image/png', kind: 'image' },
  '.jpg': { contentType: 'image/jpeg', kind: 'image' },
  '.jpeg': { contentType: 'image/jpeg', kind: 'image' },
  '.gif': { contentType: 'image/gif', kind: 'image' },
  '.webp': { contentType: 'image/webp', kind: 'image' },
  '.svg': { contentType: 'image/svg+xml', kind: 'image' },
  '.mp4': { contentType: 'video/mp4', kind: 'video' },
  '.mov': { contentType: 'video/quicktime', kind: 'video' },
  '.webm': { contentType: 'video/webm', kind: 'video' },
};

export const resolveGithubUserAssetContentType = (
  fileName: string,
  sizeBytes: number,
): { contentType: string; kind: GithubUserAssetKind } | null => {
  const extension = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();
  const resolved = CONTENT_TYPES[extension];
  if (resolved === undefined) return null;
  const limit =
    resolved.kind === 'image'
      ? GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES
      : GITHUB_USER_ASSET_VIDEO_LIMIT_BYTES;
  return sizeBytes <= limit ? resolved : null;
};

const redactedError = (error: unknown, token: string): string => {
  const text = error instanceof Error ? error.message : String(error);
  return text.split(token).join('[redacted]');
};

const repositoryOf = (
  url: string,
): { owner: string; repository: string } | null => {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname !== 'github.com' ||
      parts.length !== 4 ||
      (parts[2] !== 'issues' && parts[2] !== 'pull') ||
      !/^\d+$/.test(parts[3])
    )
      return null;
    return { owner: parts[0], repository: parts[1] };
  } catch {
    return null;
  }
};

export class GithubUserAssetUploader implements GithubUserAssetUploadPort {
  private readonly repositoryIds = new Map<string, number>();
  private retryNotBeforeEpochMs: number | null = null;

  constructor(
    private readonly options: {
      send: GithubUserAssetHttpSend;
      nowEpochMs: () => number;
      repositoryIdStore?: GithubRepositoryIdStore;
      lookupRepositoryIdWithClient?: (
        repositoryKey: string,
      ) => Promise<number | null>;
      timeouts?: {
        repositoryLookupMs: number;
        imageUploadMs: number;
        videoUploadMs: number;
      };
    },
  ) {}

  private readonly timeouts = {
    repositoryLookupMs: this.options.timeouts?.repositoryLookupMs ?? 10000,
    imageUploadMs: this.options.timeouts?.imageUploadMs ?? 60000,
    videoUploadMs: this.options.timeouts?.videoUploadMs ?? 300000,
  };

  private async withTimeout<T>(
    operation: Promise<T>,
    timeoutMs: number,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<T>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `official user-asset request timed out after ${timeoutMs}ms`,
                ),
              ),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async saveRepositoryId(
    repositoryKey: string,
    repositoryId: number,
  ): Promise<void> {
    try {
      await this.options.repositoryIdStore?.save(repositoryKey, repositoryId);
    } catch {
      return;
    }
  }

  async upload(
    request: GithubUserAssetUploadRequest,
  ): Promise<GithubUserAssetUploadOutcome> {
    const now = this.options.nowEpochMs();
    if (
      this.retryNotBeforeEpochMs !== null &&
      now < this.retryNotBeforeEpochMs
    ) {
      return {
        status: 'unavailable',
        reason: 'official user-asset endpoint is rate limited',
        retryNotBeforeEpochMs: this.retryNotBeforeEpochMs,
      };
    }
    const repository = repositoryOf(request.issueOrPullRequestUrl);
    if (repository === null) {
      return this.unavailable('unsupported issue or pull request URL');
    }
    const key = `${repository.owner}/${repository.repository}`;
    let repositoryId: number | null | undefined = this.repositoryIds.get(key);
    if (repositoryId === undefined) {
      try {
        repositoryId = await this.withTimeout(
          this.options.repositoryIdStore?.load(key) ?? Promise.resolve(null),
          this.timeouts.repositoryLookupMs,
        );
      } catch {
        repositoryId = null;
      }
      if (repositoryId !== null && repositoryId !== undefined) {
        this.repositoryIds.set(key, repositoryId);
      }
    }
    if (repositoryId === undefined || repositoryId === null) {
      try {
        repositoryId = await this.withTimeout(
          this.options.lookupRepositoryIdWithClient?.(key) ??
            Promise.resolve(null),
          this.timeouts.repositoryLookupMs,
        );
      } catch {
        repositoryId = null;
      }
      if (repositoryId !== null && repositoryId !== undefined) {
        this.repositoryIds.set(key, repositoryId);
        await this.saveRepositoryId(key, repositoryId);
      }
    }
    if (repositoryId === undefined || repositoryId === null) {
      let response: GithubUserAssetHttpResponse | null = null;
      try {
        response = await this.withTimeout(
          this.options.send({
            method: 'GET',
            url: `https://api.github.com/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repository)}`,
            headers: {
              authorization: `token ${request.token}`,
              accept: 'application/vnd.github+json',
            },
          }),
          this.timeouts.repositoryLookupMs,
        );
        const body: unknown = JSON.parse(response.bodyText);
        if (
          response.status < 200 ||
          response.status >= 300 ||
          !isRecord(body) ||
          typeof body.id !== 'number'
        ) {
          return this.unavailable(
            redactedError(response.bodyText, request.token),
          );
        }
        repositoryId = body.id;
        this.repositoryIds.set(key, repositoryId);
        await this.saveRepositoryId(key, repositoryId);
      } catch (error) {
        return this.unavailable(
          redactedError(response?.bodyText || error, request.token),
        );
      }
    }
    const uploadUrl = new URL(GITHUB_USER_ASSET_UPLOAD_ENDPOINT);
    uploadUrl.searchParams.set('name', request.fileName);
    uploadUrl.searchParams.set('content_type', request.contentType);
    uploadUrl.searchParams.set('repository_id', String(repositoryId));
    let response: GithubUserAssetHttpResponse | null = null;
    try {
      response = await this.withTimeout(
        this.options.send({
          method: 'POST',
          url: uploadUrl.toString(),
          headers: {
            authorization: `token ${request.token}`,
            accept: 'application/vnd.github+json',
            'content-type': 'application/octet-stream',
          },
          body: request.content,
        }),
        request.contentType.startsWith('video/')
          ? this.timeouts.videoUploadMs
          : this.timeouts.imageUploadMs,
      );
      if (response.status === 429) {
        const retryNotBeforeEpochMs = this.retryTime(response.headers, now);
        this.retryNotBeforeEpochMs = retryNotBeforeEpochMs;
        return {
          status: 'unavailable',
          reason: redactedError(
            response.bodyText ||
              'official user-asset endpoint returned HTTP 429',
            request.token,
          ),
          retryNotBeforeEpochMs,
        };
      }
      const body: unknown = JSON.parse(response.bodyText);
      if (
        response.status >= 200 &&
        response.status < 300 &&
        isRecord(body) &&
        typeof body.url === 'string' &&
        body.url.length > 0
      ) {
        return { status: 'uploaded', assetUrl: body.url };
      }
      return this.unavailable(
        redactedError(
          response.bodyText ||
            `official user-asset endpoint returned HTTP ${response.status}`,
          request.token,
        ),
      );
    } catch (error) {
      return this.unavailable(
        redactedError(response?.bodyText || error, request.token),
      );
    }
  }

  private unavailable(reason: string): GithubUserAssetUploadOutcome {
    return { status: 'unavailable', reason, retryNotBeforeEpochMs: null };
  }

  private retryTime(headers: Record<string, string>, now: number): number {
    const retryAfter = headers['retry-after'];
    if (retryAfter !== undefined) {
      const seconds = Number(retryAfter);
      if (Number.isFinite(seconds)) return now + seconds * 1000;
      const date = Date.parse(retryAfter);
      if (!Number.isNaN(date) && date > now) return date;
    }
    const reset = Number(headers['x-ratelimit-reset']);
    if (Number.isFinite(reset) && reset * 1000 > now) return reset * 1000;
    return now + 3600000;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

export const sendGithubHttpRequestWithFetch: GithubUserAssetHttpSend = async (
  request,
) => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body === undefined ? undefined : Buffer.from(request.body),
    redirect: 'manual',
  });
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return { status: response.status, headers, bodyText: await response.text() };
};
