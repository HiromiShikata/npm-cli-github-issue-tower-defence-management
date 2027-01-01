import {
  createConsoleListItemUpdateSyncWorkerHost,
  resolveConsoleListItemUpdateSyncWorkerPath,
} from './consoleListItemUpdateSyncWorkerHost';
import { shouldRunFoldInProcess } from '../../repositories/projectIssuesCacheFoldWorker';
import { runWithoutRateLimitWait } from '../../repositories/issue/githubRateLimitWaitPolicy';
import {
  consoleOperationIssueUrlOf,
  createPressedOperationRuntime,
  withConsoleOperationMarkers,
} from './consolePressedOperationQueue';
import {
  createConsolePressedOperationComparison,
  type ConsolePressedOperationComparison,
} from './consolePressedOperationComparison';
import {
  fetchProjectReadme,
  parseProjectReadmeConfig,
} from '../cli/projectConfig';
import { extractProjectOwner } from './consoleGithubTokenResolver';
import { readBoundedRequestBody } from '../../http/boundedRequestBody';
import {
  isClientDisconnect,
  logClientDisconnect,
} from '../../http/clientDisconnect';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomUUID,
  timingSafeEqual,
  X509Certificate,
} from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as http from 'http';
import * as http2 from 'http2';
import * as net from 'net';
import * as https from 'https';
import * as path from 'path';
import YAML from 'yaml';
import * as zlib from 'zlib';
import { WebSocketServer } from 'ws';
import { getConsoleWebPushSubscriptionStore } from './webPush/consoleWebPushSubscriptionStore';
import {
  handleConsoleWebPushSubscriptionRequest,
  readConsoleWebPushSubscriptionBody,
} from './webPush/consoleWebPushSubscriptionRequest';
import { startConsoleWebPushPolling } from './webPush/consoleWebPushPolling';
import type { ConsoleWebPushOptions } from './webPush/consoleWebPushOptions';
import { Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import type { Project } from '../../../domain/entities/Project';
import type { IssueAttachmentRepository } from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { LiveSessionRepository } from '../../../domain/usecases/adapter-interfaces/LiveSessionRepository';
import type {
  ConsoleFieldOption,
  ConsoleStoryEntry,
} from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import {
  OWNER_CALL_FILE_DIRECTORY_NAME,
  OWNER_CALL_FILE_EXTENSION,
} from '../../../domain/usecases/intmux/OwnerCallFile';
import { ensureProxyRunning } from '../../proxy/ensureProxyRunning';
import { PROXY_PORT } from '../../proxy/RateLimitCache';
import { GraphqlRateLimitError } from '../../repositories/issue/GraphqlProjectItemRepository';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { LocalStorageCacheRepository } from '../../repositories/LocalStorageCacheRepository';
import { LocalStorageRepository } from '../../repositories/LocalStorageRepository';
import { projectCacheDirectory } from '../../repositories/localStorageCacheDirectory';
import { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import type { FoldOutcome } from '../../repositories/projectIssuesCacheFoldWorker';
import type { VoiceConsoleServerEventHandler } from '../../repositories/OpenAiLiveSessionSideband';
import {
  attachVoiceConsoleBackendWithEnvironment,
  createClaudeChildSpawn,
  createClaudeEffortFlagSupportCheck,
  runClaudeHelp,
  type VoiceConsoleBackendEnvironment,
} from '../../voice-console/voiceConsoleBackendWiring';
import {
  loadLiveSessionOauthTokenSelectionSettings,
  resolveFleetConfigFilePath,
} from '../cli/fleetConfig';
import type { ConsoleTimeTrackingSelectionConfig } from '../cli/projectConfig';
import { FileSystemConsoleTabsRepository } from '../handlers/FileSystemConsoleTabsRepository';
import {
  resolveCacheDirectory,
  resolveTokenListJsonPath,
} from '../handlers/OauthTokenSelectHandler';
import {
  CLIENT_DIAGNOSTICS_REQUEST_PATH,
  handleClientDiagnosticsPost,
} from './clientDiagnostics';
import {
  actionIdOfRequestBody,
  startConsoleActionReceipt,
  type ConsoleActionReceiptTracker,
} from './consoleActionReceiptLog';
import { CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS } from './consoleActionAcceptsInProgressPaths';
import {
  CONSOLE_VERSION_HEADER,
  resolveConsoleBundleVersion,
} from './consoleBundleVersion';
import {
  buildConsoleDataResponse,
  CONSOLE_LIST_TAB_NAMES,
  parseConsoleDataRoute,
} from './consoleDataDelivery';
import {
  CONSOLE_SYNC_DEFAULT_PAGE_LIMIT,
  type ConsoleSyncService,
  createConsoleSyncService,
} from './consoleSyncDelivery';
import {
  hasOpenListStream,
  openConsoleListStream,
} from './consoleListStreamHub';
import {
  createDuplicateSweeper,
  type DuplicateSweeper,
  type DuplicateSweepRecord,
} from './consoleDuplicateSweep';
import {
  type ConsoleGithubTokenByRepositoryResolver,
  type ConsoleGithubTokenResolver,
  extractRepositoryReference,
} from './consoleGithubTokenResolver';
import {
  computeImageEntityTag,
  createImageByteCache,
  fetchProxiedImage,
  isImmutableImageUrl,
  type ImageByteCache,
  type ImageFetcher,
  isAllowedImageUrl,
  parseAllowedImageUrl,
} from './consoleImageProxy';
import {
  ATTACHMENT_KIND_REQUEST_PATH,
  ATTACHMENT_MEDIA_REQUEST_PATH,
  fetchAttachmentKind,
  type AttachmentProbe,
} from './consoleAttachmentMedia';
import { resolveAllowedUpstreamUrl } from './consoleUpstreamUrl';
import {
  ConsoleAttachmentOutbox,
  startConsoleAttachmentOutboxRetries,
} from './consoleAttachmentOutbox';
import {
  type ConsoleIssueRepositoryResolver,
  type ConsoleOperationContext,
  type ConsoleOperationResponse,
  readStoredActionRecordFor,
  type ConsoleProjectBinding,
  type ConsolePjcodeValidator,
  type ConsoleProjectRepositoryResolver,
  type ConsoleProjectResolver,
  createConsoleListsRebuilder,
  handleAttachmentUpload,
  handleComment,
  handleCreateIssue,
  handleActionStatus,
  handleCreateTaskStatus,
  handleCreateWorkflowIssue,
  handleDeleteAllComments,
  handleDeleteStory,
  handleIntmux,
  handleIssueBodyUpdate,
  handleIssueCommentBodyUpdate,
  handleIssueRename,
  handleProjectMaxPreparingUpdate,
  handleReorderStory,
  handleReview,
  handleReviewComment,
  handleSetDependedIssueUrl,
  handleSortStoriesByColor,
  handleStoryAdd,
  handleStoryColor,
  handleStoryRename,
  handleStoryUpdateDescription,
  handleTimer,
  handleTriage,
  runConsoleOperationOnce,
  reserveConsoleOperation,
  resumeConsoleElapsedCommentRetries,
  warmConsoleIssueCaches,
} from './consoleOperationApi';
import { createProjectIssuesCacheRepositoryResolver } from './consoleProjectResolver';
import {
  handleComments,
  handleCrossReferences,
  handleIssueTitle,
  handleItemBody,
  handlePrCommits,
  handlePrFiles,
  handleProjectReadmeConfig,
  handlePullRequestStatus,
  handleRelatedPrs,
  type IssueTitleStateCache,
  type PullRequestStatusCache,
} from './consoleReadApi';
import {
  readConsoleTimerSettings,
  writeConsoleTimerSettings,
} from './consoleProjectTimerStore';
import { startConsoleTimeTrackingSelectionSync } from './consoleTimeTrackingSelectionSync';
import {
  CONSOLE_STATUS_CHANGE_PATH,
  parseStatusChangeUrls,
} from './consoleStatusChangeApi';
import { createConsoleStatusChangeWiring } from './consoleStatusChangeWiring';
import {
  startConsoleStatusLabelSyncForProjects,
  startConsoleStatusLabelSyncBatch,
} from './consoleStatusLabelSync';
import { createConsoleListsSyncWriter } from './consoleListsSyncWriter';
import { ConsoleListItemIssueUpdateSyncUseCase } from '../../../domain/usecases/console/ConsoleListItemIssueUpdateSyncUseCase';
import { readProjectRowWithFreshness } from './dashboardComposeService';
import { computeDashboardContent } from './dashboardComposeWorker';
import {
  createCoalescedRunner,
  runDashboardComposeInWorker,
  terminateDashboardComposeWorkers,
  type DashboardComposeWorkerRequest,
} from './dashboardComposeWorkerClient';
export { resolveDashboardFilePath } from './dashboardComposeWorker';
import {
  buildLegoChownDockerArgs,
  buildLegoDockerArgs,
  CERTIFICATE_RENEWAL_INTERVAL_MS,
  certificateFilePaths,
  LETS_ENCRYPT_STAGING_DIRECTORY_URL,
  type LegoCommandResult,
  runDockerLegoCommand,
  selectCertificateAcquisitionMode,
  shouldScheduleCertificateRenewal,
} from './dockerLegoCertificate';
import { readConsoleIndexScriptHashSources } from './consoleIndexScriptHash';
import {
  readMermaidFrameReceiverScriptHashSource,
  readMermaidFrameScriptHashSource,
} from './mermaidFrameScriptHash';
import type { PreviousConsoleAccessToken } from './previousConsoleAccessToken';
import {
  isConsoleAccessTokenInReplacementGrace,
  sha256Hex,
  type ConsoleAccessTokenReplacementRecord,
  type ConsoleAccessTokenReplacementStore,
} from './consoleAccessTokenReplacementRecord';
import {
  buildStaticAssetResponseBody,
  isCompressibleStaticAssetPath,
  isContentHashedAssetPath,
  isVersionedMermaidFrameRequest,
  prepareStaticAssetCompression,
  selectStaticAssetEncoding,
} from './staticAssetDelivery';
import {
  createConsoleHttpRequestListener,
  type ConsoleHttpRequestListener,
} from './consoleHttpHost';
import {
  formatConsoleRequestLogLine,
  redactConsoleRequestLogPathname,
} from './consoleRequestLog';

export const DEFAULT_WEB_PORT = 9980;

const TLS_12_AEAD_CIPHERS =
  'ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256';

const HTTPS_TLS_OPTIONS: Pick<https.ServerOptions, 'ciphers' | 'minVersion'> = {
  ciphers: TLS_12_AEAD_CIPHERS,
  minVersion: 'TLSv1.2',
};

const credentialsWithHttpsTlsOptions = (
  credentials: Pick<https.ServerOptions, 'key' | 'cert'>,
): https.ServerOptions => ({ ...credentials, ...HTTPS_TLS_OPTIONS });

export const CONSOLE_TOKEN_HEADER = 'x-pv-token';

export const CONSOLE_CURRENT_ACCESS_TOKEN_HEADER =
  'X-Tdpm-Console-Current-Access-Token';

export const CONSOLE_TOKEN_COOKIE = 'pv_token';

export const CONSOLE_TOKEN_COOKIE_PLAIN_HTTP = 'pv_token_http';

export const resolveTokenCookieNames = (secure: boolean): string[] =>
  secure
    ? [CONSOLE_TOKEN_COOKIE, CONSOLE_TOKEN_COOKIE_PLAIN_HTTP]
    : [CONSOLE_TOKEN_COOKIE_PLAIN_HTTP, CONSOLE_TOKEN_COOKIE];

const PLACEHOLDER_INDEX_HTML = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>TDPM Console</title>
  </head>
  <body>
    <main>
      <h1>TDPM Console</h1>
      <p>The console UI bundle has not been built yet.</p>
    </main>
  </body>
</html>
`;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.yaml': 'text/yaml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

export const hasDotSegment = (requestPath: string): boolean =>
  requestPath
    .split('/')
    .some((segment) => segment.length > 0 && segment.startsWith('.'));

export const requiresToken = (requestPath: string): boolean =>
  requestPath.startsWith('/api/') ||
  requestPath === '/api' ||
  /^\/projects\/[^/]+\/(lists|lists\/stream|details)$/.test(requestPath) ||
  requestPath.endsWith('.json') ||
  requestPath.endsWith(OWNER_CALL_FILE_EXTENSION);

const SAFE_PJCODE = /^[A-Za-z0-9._-]+$/;

export const isConsoleAppRoute = (requestPath: string): boolean => {
  const segments = requestPath
    .split('/')
    .filter((segment) => segment.length > 0);
  if (segments.length < 2 || segments[0] !== 'projects') {
    return false;
  }
  const pjcode = segments[1];
  if (!SAFE_PJCODE.test(pjcode) || pjcode.startsWith('.')) {
    return false;
  }
  if (segments.length === 2) {
    return true;
  }
  if (segments.length !== 3) {
    return false;
  }
  const tab = segments[2];
  return CONSOLE_LIST_TAB_NAMES.some((name) => name === tab);
};

export const isTokenValid = (
  expectedToken: string,
  providedToken: string | null,
): boolean => {
  if (providedToken === null) {
    return false;
  }
  const expectedBuffer = Buffer.from(expectedToken);
  const providedBuffer = Buffer.from(providedToken);
  return (
    expectedBuffer.length === providedBuffer.length &&
    timingSafeEqual(expectedBuffer, providedBuffer)
  );
};

export const extractCookieToken = (
  cookieHeader: string | undefined,
  secure = false,
): string | null => {
  if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) {
    return null;
  }
  const valuesByName = new Map<string, string>();
  for (const segment of cookieHeader.split(';')) {
    const separatorIndex = segment.indexOf('=');
    if (separatorIndex === -1) {
      continue;
    }
    const name = segment.slice(0, separatorIndex).trim();
    if (!valuesByName.has(name)) {
      valuesByName.set(name, segment.slice(separatorIndex + 1).trim());
    }
  }
  for (const name of resolveTokenCookieNames(secure)) {
    const value = valuesByName.get(name);
    if (value === undefined || value.length === 0) {
      continue;
    }
    try {
      return decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  return null;
};

export type ConsoleTokenSource = 'query' | 'header' | 'cookie';

const getPresentedConsoleTokens = (input: {
  queryToken: string | string[] | null;
  headerToken: string | string[] | undefined;
  cookieToken: string | string[] | null;
}): Array<{ via: ConsoleTokenSource; token: string }> =>
  [
    ...(Array.isArray(input.queryToken)
      ? input.queryToken.map((token) => ({ via: 'query' as const, token }))
      : typeof input.queryToken === 'string'
        ? [{ via: 'query' as const, token: input.queryToken }]
        : []),
    ...(Array.isArray(input.headerToken)
      ? input.headerToken.map((token) => ({ via: 'header' as const, token }))
      : typeof input.headerToken === 'string'
        ? [{ via: 'header' as const, token: input.headerToken }]
        : []),
    ...(input.cookieToken === null
      ? []
      : Array.isArray(input.cookieToken)
        ? input.cookieToken.map((token) => ({ via: 'cookie' as const, token }))
        : [{ via: 'cookie' as const, token: input.cookieToken }]),
  ].filter(({ token }) => token.length > 0);

const getPresentedConsoleToken = (input: {
  queryToken: string | string[] | null;
  headerToken: string | string[] | undefined;
  cookieToken: string | null;
}):
  { via: 'none'; token: null } | { via: ConsoleTokenSource; token: string } => {
  return getPresentedConsoleTokens(input)[0] ?? { via: 'none', token: null };
};

export const extractProvidedToken = (
  queryToken: string | string[] | null,
  headerToken: string | string[] | undefined,
  cookieToken: string | null,
): string | null =>
  getPresentedConsoleToken({ queryToken, headerToken, cookieToken }).token;

export const describePresentedConsoleToken = (input: {
  queryToken: string | null;
  headerToken: string | string[] | undefined;
  cookieToken: string | null;
}): { via: ConsoleTokenSource | 'none'; tokenSha256Prefix: string | null } => {
  const presentedToken = getPresentedConsoleToken(input);
  return {
    via: presentedToken.via,
    tokenSha256Prefix:
      presentedToken.token === null
        ? null
        : createHash('sha256')
            .update(presentedToken.token, 'utf8')
            .digest('hex')
            .slice(0, 8),
  };
};

const currentConsoleAccessTokenReplacementRecord = (
  options: Pick<
    WebServerOptions,
    'consoleAccessTokenReplacementRecord' | 'consoleAccessTokenReplacementStore'
  >,
): ConsoleAccessTokenReplacementRecord | undefined =>
  options.consoleAccessTokenReplacementStore?.snapshot() ??
  options.consoleAccessTokenReplacementRecord;

export type ConsoleRequestAuthorization =
  | { outcome: 'rejected' }
  | { outcome: 'current' }
  | { outcome: 'previous'; via: ConsoleTokenSource; handoff: boolean };

export const authorizeConsoleRequest = (input: {
  accessToken: string;
  previousAccessToken: PreviousConsoleAccessToken | null;
  previousAccessTokens?: PreviousConsoleAccessToken[];
  secure: boolean;
  now: Date;
  queryToken: string | string[] | null;
  headerToken: string | string[] | undefined;
  cookieToken: string | string[] | null;
  consoleAccessTokenReplacementRecord?: ConsoleAccessTokenReplacementRecord;
  revokedConsoleAccessTokenSha256?: readonly string[];
  onPreviousAccepted?: (tokenSha256: string) => void;
}): ConsoleRequestAuthorization => {
  const revoked = new Set(input.revokedConsoleAccessTokenSha256 ?? []);
  if (revoked.has(sha256Hex(input.accessToken))) {
    return { outcome: 'rejected' };
  }
  const presentedTokens = getPresentedConsoleTokens(input).filter(
    ({ token }) => !revoked.has(sha256Hex(token)),
  );
  if (presentedTokens.length === 0) {
    return { outcome: 'rejected' };
  }
  if (
    presentedTokens.some(({ token }) => isTokenValid(input.accessToken, token))
  ) {
    return { outcome: 'current' };
  }
  const acceptPrevious = (
    presentedToken: {
      token: string;
      via: ConsoleTokenSource;
    },
    handoff: boolean,
  ): ConsoleRequestAuthorization => {
    input.onPreviousAccepted?.(sha256Hex(presentedToken.token));
    return { outcome: 'previous', via: presentedToken.via, handoff };
  };
  const previousAccessTokens = [
    input.previousAccessToken,
    ...(input.previousAccessTokens ?? []),
  ].filter((token): token is PreviousConsoleAccessToken => token !== null);
  if (input.secure) {
    for (const presentedToken of presentedTokens) {
      if (
        previousAccessTokens.some(
          (previousAccessToken) =>
            input.now.getTime() < previousAccessToken.expiresAt.getTime() &&
            isTokenValid(previousAccessToken.token, presentedToken.token),
        )
      ) {
        return acceptPrevious(presentedToken, true);
      }
      if (
        isConsoleAccessTokenInReplacementGrace({
          record: input.consoleAccessTokenReplacementRecord ?? {
            currentTokenSha256: null,
            replacedTokens: [],
          },
          presentedTokenSha256: sha256Hex(presentedToken.token),
          now: input.now,
        })
      ) {
        return acceptPrevious(presentedToken, false);
      }
    }
  }
  return { outcome: 'rejected' };
};

export const formatRejectedConsoleAccessTokenLog = (input: {
  pathname: string;
  via: ConsoleTokenSource | 'none';
  tokenSha256Prefix: string | null;
  userAgent: string | undefined;
  remoteAddress?: string;
}): string =>
  `${new Date().toISOString()} consoleAuth: rejected access token path=${input.pathname} via=${input.via} tokenSha256Prefix=${input.tokenSha256Prefix ?? 'none'} userAgent=${(input.userAgent ?? '').slice(0, 120)} remoteAddress=${input.remoteAddress ?? ''}`;

export const createConsoleRejectionLogLimiter = (input: {
  intervalMs: number;
  now: () => number;
  maxEntries: number;
}): ((key: string) => boolean) => {
  const lastLoggedAtByKey = new Map<string, number>();
  return (key: string): boolean => {
    const currentTime = input.now();
    const oldestLoggedAt = lastLoggedAtByKey.values().next().value;
    if (oldestLoggedAt !== undefined && currentTime < oldestLoggedAt) {
      lastLoggedAtByKey.clear();
    }
    for (const [storedKey, loggedAt] of lastLoggedAtByKey) {
      if (currentTime - loggedAt >= input.intervalMs) {
        lastLoggedAtByKey.delete(storedKey);
        continue;
      }
      break;
    }
    const lastLoggedAt = lastLoggedAtByKey.get(key);
    if (lastLoggedAt !== undefined) {
      return false;
    }
    if (lastLoggedAtByKey.size >= input.maxEntries) {
      return false;
    }
    lastLoggedAtByKey.set(key, currentTime);
    return true;
  };
};

const consoleRejectionLogLimiter = createConsoleRejectionLogLimiter({
  intervalMs: 60000,
  now: () => Date.now(),
  maxEntries: 1000,
});

const redactConsoleRequestPath = (
  pathname: string,
  accessToken: string,
  previousAccessToken: PreviousConsoleAccessToken | null,
  previousAccessTokens: PreviousConsoleAccessToken[] | undefined,
): string => {
  const tokens = [
    accessToken,
    previousAccessToken?.token,
    ...(previousAccessTokens ?? []).map(({ token }) => token),
  ].filter(
    (token): token is string => typeof token === 'string' && token.length > 0,
  );
  return pathname
    .split('/')
    .map((segment) =>
      tokens.some((token) => segment.includes(token)) ||
      /^[A-Za-z0-9_-]{20,}$/.test(segment)
        ? ':redacted'
        : segment,
    )
    .join('/');
};

const logRejectedConsoleAccessToken = (
  request: http.IncomingMessage,
  requestUrl: URL,
  options: Pick<
    WebServerOptions,
    'accessToken' | 'previousAccessToken' | 'previousAccessTokens'
  >,
  queryToken: string | null,
  headerToken: string | string[] | undefined,
  cookieToken: string | null,
): void => {
  const presentedToken = describePresentedConsoleToken({
    queryToken,
    headerToken,
    cookieToken,
  });
  const remoteAddress = request.socket.remoteAddress;
  const pathname = redactConsoleRequestPath(
    requestUrl.pathname,
    options.accessToken,
    options.previousAccessToken ?? null,
    options.previousAccessTokens,
  );
  const key = `${presentedToken.tokenSha256Prefix ?? 'none'}:${pathname}:${remoteAddress ?? ''}`;
  if (!consoleRejectionLogLimiter(key)) return;
  console.info(
    formatRejectedConsoleAccessTokenLog({
      pathname,
      via: presentedToken.via,
      tokenSha256Prefix: presentedToken.tokenSha256Prefix,
      userAgent: request.headers['user-agent'],
      remoteAddress,
    }),
  );
};

export const formatPreviousConsoleAccessTokenLog = (input: {
  pathname: string;
  via: ConsoleTokenSource;
  userAgent: string | undefined;
  remoteAddress?: string;
}): string =>
  `${new Date().toISOString()} consoleAuth: issued current access token to previous token client path=${input.pathname} via=${input.via} userAgent=${(input.userAgent ?? '').slice(0, 120)} remoteAddress=${input.remoteAddress ?? ''}`;

export const formatRecordAcceptedConsoleAccessTokenLog = (input: {
  pathname: string;
  via: ConsoleTokenSource;
  userAgent: string | undefined;
  remoteAddress?: string;
}): string =>
  `${new Date().toISOString()} consoleAuth: accepted replaced access token from record path=${input.pathname} via=${input.via} userAgent=${(input.userAgent ?? '').slice(0, 120)} remoteAddress=${input.remoteAddress ?? ''}`;

export const CONSOLE_TOKEN_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export const buildTokenCookie = (token: string, secure = false): string =>
  `${secure ? CONSOLE_TOKEN_COOKIE : CONSOLE_TOKEN_COOKIE_PLAIN_HTTP}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${CONSOLE_TOKEN_COOKIE_MAX_AGE_SECONDS}${secure ? '; Secure' : ''}`;

const handoffCurrentAccessToken = (
  options: WebServerOptions,
  request: http.IncomingMessage,
  response: http.ServerResponse,
  requestUrl: URL,
  authorization: ConsoleRequestAuthorization,
): void => {
  if (authorization.outcome !== 'previous') return;
  if (!authorization.handoff) {
    console.info(
      formatRecordAcceptedConsoleAccessTokenLog({
        pathname: redactConsoleRequestLogPathname(requestUrl.pathname),
        via: authorization.via,
        userAgent: request.headers['user-agent'],
        remoteAddress: request.socket.remoteAddress,
      }),
    );
    return;
  }
  response.setHeader('Set-Cookie', buildTokenCookie(options.accessToken, true));
  response.setHeader(CONSOLE_CURRENT_ACCESS_TOKEN_HEADER, options.accessToken);
  console.info(
    formatPreviousConsoleAccessTokenLog({
      pathname: redactConsoleRequestLogPathname(requestUrl.pathname),
      via: authorization.via,
      userAgent: request.headers['user-agent'],
      remoteAddress: request.socket.remoteAddress,
    }),
  );
};

export const buildKeylessLocation = (requestUrl: URL): string => {
  const params = new URLSearchParams(requestUrl.searchParams);
  params.delete('k');
  const query = params.toString();
  return query.length > 0
    ? `${requestUrl.pathname}?${query}`
    : requestUrl.pathname;
};

const contentTypeForPath = (filePath: string): string => {
  const extension = path.extname(filePath).toLowerCase();
  return MIME_TYPES[extension] ?? 'application/octet-stream';
};

const resolveStaticFilePath = (
  uiDistDir: string,
  requestPath: string,
): string | null => {
  const relativePath = requestPath === '/' ? '/index.html' : requestPath;
  const normalized = path
    .normalize(relativePath)
    .replace(/^(\.\.(\/|\\|$))+/, '');
  const candidate = path.join(uiDistDir, normalized);
  const resolvedRoot = path.resolve(uiDistDir);
  const resolvedCandidate = path.resolve(candidate);
  if (
    resolvedCandidate !== resolvedRoot &&
    !resolvedCandidate.startsWith(resolvedRoot + path.sep)
  ) {
    return null;
  }
  return resolvedCandidate;
};

const readStaticFile = (filePath: string): Buffer | null => {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return null;
    }
    return fs.readFileSync(filePath);
  } catch {
    return null;
  }
};

export type LiveSessionSidebandConnector = {
  attach(
    sessionId: string,
    handleServerEvent: VoiceConsoleServerEventHandler,
    handleClosed?: () => void,
  ): Promise<void>;
};

export type LiveSessionCloser = {
  close(sessionId: string): Promise<void>;
};

export type WebServerOptions = {
  projectCacheFoldRunner?: (options: {
    cachePath: string;
    key: string;
  }) => Promise<FoldOutcome>;
  accessToken: string;
  requestBodyMaxBytes?: number;
  enableConsoleV2IssueOperations?: boolean;
  listenHost?: string;
  previousAccessToken?: PreviousConsoleAccessToken | null;
  previousAccessTokens?: PreviousConsoleAccessToken[];
  consoleAccessTokenReplacementRecord?: ConsoleAccessTokenReplacementRecord;
  consoleAccessTokenReplacementStore?: ConsoleAccessTokenReplacementStore;
  revokedConsoleAccessTokenSha256?: readonly string[];
  uiDistDir: string;
  v2UiDistDir?: string;
  consoleDataOutputDir: string | null;
  consoleSyncService?: ConsoleSyncService;
  projectIssuesCacheRepository?: Pick<ProjectIssuesCacheRepository, 'read'>;
  projectIssuesCacheRepositoryResolver?: (
    pjcode: string,
  ) => Pick<ProjectIssuesCacheRepository, 'read'>;
  consoleTimeTrackingSelection?: ConsoleTimeTrackingSelectionConfig;
  consoleWebPush?: ConsoleWebPushOptions | null;
  consoleCachedFirstNavigationEnabled?: boolean;
  consoleActionStoreDir?: string | null;
  pressedOperationResendIntervalMs?: number;
  attachmentOutbox?: ConsoleAttachmentOutbox;
  createdIssueListingDelaysMs?: readonly number[];
  inTmuxDataDir: string | null;
  dashboardDir: string | null;
  dashboardDataDir: string | null;
  dashboardProjectNames: string[];
  writesConsoleListsFromStatusSync?: boolean;
  dashboardProjectConfigDirectory?: string | null;
  dashboardProjectUrls?: Record<string, string> | null;
  fleetTaskCreateUrl?: string | null;
  resolveGithubToken?: ConsoleGithubTokenResolver | null;
  resolveGithubTokenCandidates?: (owner: string) => string[];
  resolveGithubTokenByRepository?: ConsoleGithubTokenByRepositoryResolver | null;
  imageFetcher?: ImageFetcher | null;
  attachmentProbe?: AttachmentProbe;
  attachmentMediaFetcher?: AttachmentMediaFetcher;
  imageByteCache?: ImageByteCache;
  issueRepository?: IssueRepository | null;
  liveSessionRepository?: LiveSessionRepository | null;
  liveSessionSideband?: LiveSessionSidebandConnector | null;
  liveSessionCloser?: LiveSessionCloser | null;
  resolveIssueRepository?: ConsoleIssueRepositoryResolver | null;
  resolveIssueRepositoryForProjectUrl?:
    ((projectUrl: string) => IssueRepository) | null;
  resolveUnqueuedIssueRepository?: ConsoleIssueRepositoryResolver | null;
  resolveProject?: ConsoleProjectResolver | null;
  isPjcodeConfigured?: ConsolePjcodeValidator | null;
  isRepositoryConfigured?:
    ((owner: string, repository: string) => boolean) | null;
  resolveProjectRepository?: ConsoleProjectRepositoryResolver | null;
  resolveUnqueuedProjectRepository?: ConsoleProjectRepositoryResolver | null;
  invalidateProject?: ((pjcode: string) => void) | null;
  issueAttachmentRepository?: IssueAttachmentRepository | null;
  updateProjectCacheEntry?:
    ((pjcode: string, updatedProject: Project) => void) | null;
  issueTitleStateCache?: IssueTitleStateCache | null;
  pullRequestStatusCache?: PullRequestStatusCache | null;
  consoleErrorReporter?:
    | ((
        error: unknown,
        requestPath: string,
        requestBody?: Record<string, unknown>,
      ) => Promise<void>)
    | null;
  httpsPort?: number;
  acmeIpAddress?: string;
  acmeDataDirectory?: string;
  acmeServerUrl?: string;
  runLegoCommand?: (
    args: string[],
  ) => Promise<{ exitCode: number; output: string }>;
  hasOpenListStream?: (pjcode: string) => boolean;
  statusWatchFetch?: typeof fetch;
  recordConsoleListRequest?: (pjcode: string) => void;
  statusChangeProcessor?: {
    submit: (
      urls: string[],
      trigger: 'api' | 'watch',
    ) => Promise<boolean | void>;
  };
};

const FLAT_IN_TMUX_PREFIX = '/in-tmux-by-human/';

const FLAT_IN_TMUX_FILE = /^[A-Za-z0-9._-]+\.json$/;

const NAME_SEGMENT = '[A-Za-z0-9_-][A-Za-z0-9._-]*';

const OWNER_CALL_FILE = new RegExp(
  `^${OWNER_CALL_FILE_DIRECTORY_NAME}/${NAME_SEGMENT}/${NAME_SEGMENT}${OWNER_CALL_FILE_EXTENSION.replace('.', '\\.')}$`,
);

export const DASHBOARD_REQUEST_PATH = '/tdpm.txt';
export const CONSOLE_OPERATION_SLOW_LOG_MS = 5000;

export const IMAGE_PROXY_REQUEST_PATH = '/api/img';
export const LOCAL_ATTACHMENT_REQUEST_PATH = '/api/attachment-local';

export type AttachmentMediaFetcher = (
  url: string,
  headers: Record<string, string>,
) => Promise<{
  status: number;
  contentType: string | null;
  headers: Record<string, string>;
  body: NodeJS.ReadableStream | null;
}>;

export const isOwnerCallFileRequestPath = (requestPath: string): boolean =>
  requestPath.startsWith(FLAT_IN_TMUX_PREFIX) &&
  OWNER_CALL_FILE.test(requestPath.slice(FLAT_IN_TMUX_PREFIX.length));

export const resolveFlatInTmuxFilePath = (
  inTmuxDataDir: string,
  requestPath: string,
): string | null => {
  if (!requestPath.startsWith(FLAT_IN_TMUX_PREFIX)) {
    return null;
  }
  const relativePath = requestPath.slice(FLAT_IN_TMUX_PREFIX.length);
  if (
    relativePath.length === 0 ||
    !(
      FLAT_IN_TMUX_FILE.test(relativePath) || OWNER_CALL_FILE.test(relativePath)
    )
  ) {
    return null;
  }
  const candidate = path.join(inTmuxDataDir, relativePath);
  const resolvedRoot = path.resolve(inTmuxDataDir);
  const resolvedCandidate = path.resolve(candidate);
  if (!resolvedCandidate.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return resolvedCandidate;
};

const sendNotFound = (response: http.ServerResponse): void => {
  response.writeHead(404, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end('Not Found');
};

const sendUnauthorized = (response: http.ServerResponse): void => {
  response.writeHead(401, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end('Unauthorized');
};

const sendBadRequest = (response: http.ServerResponse): void => {
  response.writeHead(400, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end('Bad Request');
};

const serveBootstrapIndex = (response: http.ServerResponse): void => {
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  response.end(PLACEHOLDER_INDEX_HTML);
};

const serveIndexHtml = (
  options: WebServerOptions,
  request: http.IncomingMessage,
  response: http.ServerResponse,
): Promise<void> => {
  const indexFilePath = resolveStaticFilePath(options.uiDistDir, '/index.html');
  const indexContent =
    indexFilePath === null ? null : readStaticFile(indexFilePath);
  if (indexFilePath === null || indexContent === null) {
    serveBootstrapIndex(response);
    return Promise.resolve();
  }
  const content =
    options.consoleCachedFirstNavigationEnabled === true
      ? Buffer.from(
          indexContent
            .toString()
            .replace(
              /<head(\s[^>]*)?>/i,
              '$&<meta name="console-feature-flags" content=\'{"consoleCachedFirstNavigation":true}\'>',
            ),
        )
      : indexContent;
  return buildStaticAssetResponseBody({
    filePath: indexFilePath,
    content,
    acceptEncoding: request.headers['accept-encoding'],
  }).then((assetResponse) => {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      Vary: 'Accept-Encoding',
      ...(assetResponse.encoding === 'identity'
        ? {}
        : { 'Content-Encoding': assetResponse.encoding }),
      'Content-Length': String(assetResponse.body.length),
    });
    response.end(assetResponse.body);
  });
};

const redirectStrippingToken = (
  response: http.ServerResponse,
  requestUrl: URL,
  cookieToken: string | null,
  secure = false,
): void => {
  response.writeHead(302, {
    Location: buildKeylessLocation(requestUrl),
    ...(cookieToken === null
      ? {}
      : { 'Set-Cookie': buildTokenCookie(cookieToken, secure) }),
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  });
  response.end();
};

const sendJson = (
  response: http.ServerResponse,
  statusCode: number,
  body: unknown,
): void => {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
};

const sendImage = (
  response: http.ServerResponse,
  contentType: string,
  body: Buffer,
  cacheControl: string,
  entityTag: string,
): void => {
  response.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(body.length),
    'Cache-Control': cacheControl,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
    ETag: entityTag,
  });
  response.end(body);
};

const defaultAttachmentMediaFetcher: AttachmentMediaFetcher = async (
  url,
  headers,
) => {
  const resolved = resolveAllowedUpstreamUrl(url);
  if (resolved === null) {
    throw new Error('url not in allowed domain');
  }
  const upstreamResponse = await fetch(resolved, {
    headers,
    redirect: 'follow',
  });
  const body = upstreamResponse.body;
  return {
    status: upstreamResponse.status,
    contentType: upstreamResponse.headers.get('content-type'),
    headers: Object.fromEntries(upstreamResponse.headers.entries()),
    body:
      body === null
        ? null
        : Readable.from(
            (async function* () {
              const reader = body.getReader();
              let completed = false;
              try {
                while (true) {
                  const chunk = await reader.read();
                  if (chunk.done) {
                    completed = true;
                    return;
                  }
                  yield chunk.value;
                }
              } finally {
                if (!completed) await reader.cancel();
              }
            })(),
          ),
  };
};

const resolveGithubTokenForItem = (
  options: WebServerOptions,
  itemUrl: string,
): string | null => {
  const resolveGithubToken = options.resolveGithubToken ?? null;
  if (resolveGithubToken === null) return null;
  const repositoryReference = extractRepositoryReference(itemUrl);
  if (repositoryReference === null) return '';
  const repositoryAwareTokenResolver =
    options.resolveGithubTokenByRepository ?? null;
  return repositoryAwareTokenResolver === null
    ? resolveGithubToken(repositoryReference.owner)
    : repositoryAwareTokenResolver(
        repositoryReference.owner,
        repositoryReference.repo,
      );
};

const handleImageProxy = async (
  options: WebServerOptions,
  request: http.IncomingMessage,
  response: http.ServerResponse,
  searchParams: URLSearchParams,
): Promise<void> => {
  if (
    options.resolveGithubToken === null ||
    options.resolveGithubToken === undefined
  ) {
    sendJson(response, 502, { error: 'github token is not configured' });
    return;
  }
  const itemUrl = searchParams.get('itemUrl') ?? '';
  if (extractRepositoryReference(itemUrl) === null) {
    sendJson(response, 400, {
      error: 'missing or unreadable itemUrl parameter',
    });
    return;
  }
  const resolvedGithubToken = resolveGithubTokenForItem(options, itemUrl);
  if (resolvedGithubToken === null) {
    sendJson(response, 502, { error: 'github token is not configured' });
    return;
  }
  if (resolvedGithubToken.length === 0) {
    sendJson(response, 502, { error: 'github token is not configured' });
    return;
  }
  const url = searchParams.get('url') ?? '';
  const result = await fetchProxiedImage(
    url,
    resolvedGithubToken,
    options.imageFetcher ?? undefined,
    options.imageByteCache,
  );
  if (!result.ok) {
    sendJson(response, result.statusCode, { error: result.error });
    return;
  }
  const cacheControl = isImmutableImageUrl(url)
    ? 'private, max-age=31536000, immutable'
    : 'private, max-age=300';
  const entityTag = computeImageEntityTag(result.body);
  if (request.headers['if-none-match'] === entityTag) {
    response.writeHead(304, {
      'Cache-Control': cacheControl,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      ETag: entityTag,
    });
    response.end();
    return;
  }
  const rangeHeader = request.headers.range;
  if (rangeHeader !== undefined && rangeHeader.startsWith('bytes=')) {
    const range =
      rangeHeader.slice('bytes='.length).split(',')[0]?.trim() ?? '';
    const match = /^(\d*)-(\d*)$/.exec(range);
    if (match === null || (match[1] === '' && match[2] === '')) {
      response.writeHead(416, {
        'Content-Range': `bytes */${result.body.length}`,
      });
      response.end();
      return;
    }
    const total = result.body.length;
    const start =
      match[1] === ''
        ? Math.max(0, total - Number(match[2]))
        : Number(match[1]);
    let end =
      match[1] === ''
        ? total - 1
        : match[2] === ''
          ? total - 1
          : Number(match[2]);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start >= total ||
      start > end
    ) {
      response.writeHead(416, { 'Content-Range': `bytes */${total}` });
      response.end();
      return;
    }
    end = Math.min(end, total - 1);
    const body = result.body.subarray(start, end + 1);
    response.writeHead(206, {
      'Content-Type': result.contentType,
      'Content-Length': String(body.length),
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': cacheControl,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
      ETag: entityTag,
    });
    response.end(body);
    return;
  }
  response.setHeader('Accept-Ranges', 'bytes');
  sendImage(response, result.contentType, result.body, cacheControl, entityTag);
};

const handleLocalAttachment = async (
  options: WebServerOptions,
  response: http.ServerResponse,
  searchParams: URLSearchParams,
): Promise<void> => {
  const outbox = options.attachmentOutbox;
  const id = searchParams.get('id');
  if (outbox === undefined || id === null) {
    sendNotFound(response);
    return;
  }
  const attachment = await outbox.readAttachment(id);
  if (attachment === null) {
    sendNotFound(response);
    return;
  }
  response.writeHead(200, {
    'Content-Type': attachment.contentType,
    'Content-Length': String(attachment.content.length),
    'Cache-Control': 'private, max-age=300',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
  });
  response.end(attachment.content);
};

const handleAttachmentKind = async (
  options: WebServerOptions,
  response: http.ServerResponse,
  searchParams: URLSearchParams,
): Promise<void> => {
  const itemUrl = searchParams.get('itemUrl') ?? '';
  if (
    options.resolveGithubToken === null ||
    options.resolveGithubToken === undefined
  ) {
    sendJson(response, 502, { error: 'github token is not configured' });
    return;
  }
  if (extractRepositoryReference(itemUrl) === null) {
    sendJson(response, 400, {
      error: 'missing or unreadable itemUrl parameter',
    });
    return;
  }
  const token = resolveGithubTokenForItem(options, itemUrl);
  if (token === null || token.length === 0) {
    sendJson(response, 502, { error: 'github token is not configured' });
    return;
  }
  const result = await fetchAttachmentKind(
    searchParams.get('url') ?? '',
    token,
    options.attachmentProbe,
  );
  sendJson(
    response,
    result.ok ? 200 : result.statusCode,
    result.ok ? { kind: result.kind } : { error: result.error },
  );
};

const handleAttachmentMedia = async (
  options: WebServerOptions,
  request: http.IncomingMessage,
  response: http.ServerResponse,
  searchParams: URLSearchParams,
): Promise<void> => {
  const itemUrl = searchParams.get('itemUrl') ?? '';
  if (
    options.resolveGithubToken === null ||
    options.resolveGithubToken === undefined
  ) {
    sendJson(response, 502, { error: 'github token is not configured' });
    return;
  }
  if (extractRepositoryReference(itemUrl) === null) {
    sendJson(response, 400, {
      error: 'missing or unreadable itemUrl parameter',
    });
    return;
  }
  const token = resolveGithubTokenForItem(options, itemUrl);
  if (token === null || token.length === 0) {
    sendJson(response, 502, { error: 'github token is not configured' });
    return;
  }
  const url = searchParams.get('url') ?? '';
  if (!isAllowedImageUrl(url)) {
    sendJson(response, 400, { error: 'url not in allowed domain' });
    return;
  }
  const allowedUrl = parseAllowedImageUrl(url);
  if (allowedUrl === null) {
    sendJson(response, 400, { error: 'url not in allowed domain' });
    return;
  }
  const headers: Record<string, string> = { Authorization: `token ${token}` };
  const range = request.headers.range;
  if (typeof range === 'string') headers.Range = range;
  let result: Awaited<ReturnType<AttachmentMediaFetcher>>;
  try {
    result = await (
      options.attachmentMediaFetcher ?? defaultAttachmentMediaFetcher
    )(allowedUrl.toString(), headers);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    sendJson(response, 502, { error: `proxy error: ${detail}` });
    return;
  }
  if (result.status !== 200 && result.status !== 206) {
    sendJson(response, 502, { error: `upstream ${result.status}` });
    return;
  }
  if (
    !result.contentType
      ?.split(';', 1)[0]
      .trim()
      .toLowerCase()
      .startsWith('video/')
  ) {
    sendJson(response, 415, { error: 'unsupported media content type' });
    return;
  }
  const upstreamHeaders = Object.fromEntries(
    Object.entries(result.headers).map(([name, value]) => [
      name.toLowerCase(),
      value,
    ]),
  );
  const responseHeaders = {
    'Content-Type': result.contentType,
    'Accept-Ranges': 'bytes',
    ...(upstreamHeaders['content-length'] === undefined
      ? {}
      : { 'Content-Length': upstreamHeaders['content-length'] }),
    ...(upstreamHeaders['content-range'] === undefined
      ? {}
      : { 'Content-Range': upstreamHeaders['content-range'] }),
    'Cache-Control': 'private, max-age=300',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
  };
  if (result.body === null) {
    response.writeHead(result.status, responseHeaders);
    response.end();
    return;
  }
  let responseHeadersWritten = false;
  const destination = new Writable({
    write(chunk, encoding, callback) {
      if (!responseHeadersWritten) {
        response.writeHead(result.status, responseHeaders);
        responseHeadersWritten = true;
      }
      response.write(chunk, encoding, callback);
    },
    final(callback) {
      if (!responseHeadersWritten) {
        response.writeHead(result.status, responseHeaders);
        responseHeadersWritten = true;
      }
      response.end(callback);
    },
  });
  const abortUpstream = (): void => {
    if (!response.writableEnded) destination.destroy();
  };
  response.once('close', abortUpstream);
  try {
    await pipeline(result.body, destination);
  } catch (error) {
    if (!responseHeadersWritten && !response.headersSent) {
      sendJson(response, 502, {
        error: `proxy error: ${error instanceof Error ? error.message : String(error)}`,
      });
    } else if (!response.destroyed) {
      response.destroy();
    }
  } finally {
    response.off('close', abortUpstream);
  }
};

const REVALIDATE_EVERY_TIME_CACHE_CONTROL = 'private, no-cache';

const computeDataEntityTag = (body: string, encoding: string): string =>
  `"${createHash('sha256').update(body).digest('base64url')}-${encoding}"`;

const stripWeakPrefix = (entityTag: string): string =>
  entityTag.startsWith('W/') ? entityTag.slice(2) : entityTag;

const doesIfNoneMatchMatch = (
  ifNoneMatch: string | undefined,
  entityTag: string,
): boolean => {
  if (ifNoneMatch === undefined) {
    return false;
  }
  const candidates = ifNoneMatch.split(',').map((tag) => tag.trim());
  return candidates.some(
    (candidate) =>
      candidate === '*' || stripWeakPrefix(candidate) === entityTag,
  );
};

const compressDataBody = (
  body: string,
  encoding: 'br' | 'gzip',
): Promise<Buffer> =>
  new Promise<Buffer>((resolve, reject) => {
    if (encoding === 'br') {
      zlib.brotliCompress(
        body,
        { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } },
        (error, result) => (error === null ? resolve(result) : reject(error)),
      );
      return;
    }
    zlib.gzip(body, (error, result) =>
      error === null ? resolve(result) : reject(error),
    );
  });

const sendDataResponse = async (
  request: http.IncomingMessage,
  response: http.ServerResponse,
  statusCode: number,
  contentType: string,
  body: string,
  extraHeaders: Record<string, string> = {},
): Promise<void> => {
  const isRevalidatable = statusCode >= 200 && statusCode < 300;
  const cacheControl = isRevalidatable
    ? REVALIDATE_EVERY_TIME_CACHE_CONTROL
    : 'no-store';
  const ifNoneMatch = request.headers['if-none-match'];
  const sendNotModified = (entityTag: string): void => {
    response.writeHead(304, {
      'Cache-Control': cacheControl,
      ETag: entityTag,
      Vary: 'Accept-Encoding',
      ...extraHeaders,
    });
    response.end();
  };
  const isNotModifiedFor = (entityTag: string | null): boolean =>
    entityTag !== null && doesIfNoneMatchMatch(ifNoneMatch, entityTag);
  const entityTagFor = (contentEncoding: string): string | null =>
    isRevalidatable ? computeDataEntityTag(body, contentEncoding) : null;
  const buildEntityTagHeaders = (
    entityTag: string | null,
  ): Record<string, string> => (entityTag === null ? {} : { ETag: entityTag });
  const encoding = selectStaticAssetEncoding(
    request.headers['accept-encoding'],
  );
  if (encoding !== 'identity') {
    const compressionEntityTag = entityTagFor(encoding);
    if (
      compressionEntityTag !== null &&
      isNotModifiedFor(compressionEntityTag)
    ) {
      sendNotModified(compressionEntityTag);
      return;
    }
    try {
      const compressed = await compressDataBody(body, encoding);
      response.writeHead(statusCode, {
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
        'Content-Encoding': encoding,
        'Content-Length': String(compressed.length),
        Vary: 'Accept-Encoding',
        ...buildEntityTagHeaders(compressionEntityTag),
        ...extraHeaders,
      });
      response.end(compressed);
      return;
    } catch (error) {
      console.error(`${encoding} compression failed`, error);
    }
  }
  const identityEntityTag = entityTagFor('identity');
  if (identityEntityTag !== null && isNotModifiedFor(identityEntityTag)) {
    sendNotModified(identityEntityTag);
    return;
  }
  response.writeHead(statusCode, {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    Vary: 'Accept-Encoding',
    ...buildEntityTagHeaders(identityEntityTag),
    ...extraHeaders,
  });
  response.end(body);
};

const sendConsoleSyncResponse = async (
  request: http.IncomingMessage,
  response: http.ServerResponse,
  body: string,
  extraHeaders: Record<string, string> = {},
): Promise<void> =>
  sendDataResponse(
    request,
    response,
    200,
    'application/json; charset=utf-8',
    body,
    extraHeaders,
  );

const sendReadApiJsonResponse = async (
  request: http.IncomingMessage,
  response: http.ServerResponse,
  statusCode: number,
  body: unknown,
): Promise<void> => {
  if (statusCode < 200 || statusCode >= 300) {
    sendJson(response, statusCode, body);
    return;
  }
  await sendDataResponse(
    request,
    response,
    statusCode,
    'application/json; charset=utf-8',
    JSON.stringify(body),
  );
};

const sendRequestBodyTooLarge = (response: http.ServerResponse): void => {
  if (response.req?.httpVersionMajor !== 2)
    response.setHeader('Connection', 'close');
  sendJson(response, 413, { error: 'request body is too large' });
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const actionStateOf = (value: unknown): string | null =>
  isRecord(value) && typeof value.state === 'string' ? value.state : null;

const parseRequestBody = (raw: string): Record<string, unknown> | null => {
  if (raw.length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  return parsed;
};

export const CONSOLE_TIMER_SETTINGS_REQUEST_PATH = '/api/timersettings';

export const handleConsoleTimerSettingsRead = (
  consoleDataOutputDir: string | null,
): { statusCode: number; body: unknown } => ({
  statusCode: 200,
  body:
    consoleDataOutputDir === null
      ? null
      : readConsoleTimerSettings(consoleDataOutputDir),
});

export const handleConsoleTimerSettingsSave = (
  consoleDataOutputDir: string | null,
  isPjcodeConfigured: ConsolePjcodeValidator | null,
  body: Record<string, unknown>,
): { statusCode: number; body: unknown } => {
  if (consoleDataOutputDir === null) {
    return {
      statusCode: 502,
      body: { error: 'consoleDataOutputDir is not configured' },
    };
  }
  if (isPjcodeConfigured === null) {
    return {
      statusCode: 502,
      body: { error: 'project configuration is unavailable' },
    };
  }
  if (typeof body.timerMode !== 'boolean' || !isRecord(body.projectMinutes)) {
    return {
      statusCode: 400,
      body: { error: 'timerMode and projectMinutes have invalid types' },
    };
  }
  const projectMinutes: Record<string, number> = {};
  for (const [pjcode, minutes] of Object.entries(body.projectMinutes)) {
    if (!isPjcodeConfigured(pjcode)) {
      return {
        statusCode: 400,
        body: { error: `pjcode is not configured: ${pjcode}` },
      };
    }
    if (
      typeof minutes !== 'number' ||
      !Number.isInteger(minutes) ||
      minutes < 0
    ) {
      return {
        statusCode: 400,
        body: { error: 'project minutes must be non-negative integers' },
      };
    }
    projectMinutes[pjcode] = minutes;
  }
  const settings = { timerMode: body.timerMode, projectMinutes };
  writeConsoleTimerSettings(consoleDataOutputDir, settings);
  return { statusCode: 200, body: settings };
};

const createStoriesListJsonPath = (input: {
  consoleDataOutputDir: string;
  pjcode: string;
}): string =>
  path.join(input.consoleDataOutputDir, input.pjcode, 'stories', 'list.json');

const buildNameWithOwnerByPjcode = (
  options: WebServerOptions,
): Record<string, string> => {
  const nameWithOwnerByPjcode: Record<string, string> = {};
  if (options.consoleDataOutputDir === null) {
    return nameWithOwnerByPjcode;
  }
  for (const pjcode of options.dashboardProjectNames) {
    const storiesPath = createStoriesListJsonPath({
      consoleDataOutputDir: options.consoleDataOutputDir,
      pjcode,
    });
    try {
      const raw = fs.readFileSync(storiesPath, 'utf-8');
      const data: unknown = JSON.parse(raw);
      if (isRecord(data)) {
        const { defaultNameWithOwner } = data;
        if (
          typeof defaultNameWithOwner === 'string' &&
          defaultNameWithOwner.length > 0
        ) {
          nameWithOwnerByPjcode[pjcode] = defaultNameWithOwner;
        }
      }
    } catch {}
  }
  return nameWithOwnerByPjcode;
};

const resolveWorkflowOwningPjcode = (
  options: WebServerOptions,
  nameWithOwnerByPjcode: Record<string, string>,
): string | null => {
  const fleetTaskCreateUrl = options.fleetTaskCreateUrl ?? null;
  if (fleetTaskCreateUrl === null) {
    return null;
  }
  const match = fleetTaskCreateUrl.match(/github\.com\/([^/]+\/[^/]+)/);
  if (match === null) {
    return null;
  }
  const fleetRepositoryNameWithOwner = match[1];
  const matchingEntry = Object.entries(nameWithOwnerByPjcode).find(
    ([, nameWithOwner]) => nameWithOwner === fleetRepositoryNameWithOwner,
  );
  return matchingEntry !== undefined ? matchingEntry[0] : null;
};

const resolveWorkflowStoryAndAgentOptions = async (
  options: WebServerOptions,
  workflowOwningPjcode: string | null,
): Promise<{
  workflowStoryEntries: ConsoleStoryEntry[] | null;
  workflowAgentOptions: ConsoleFieldOption[] | null;
}> => {
  const none = { workflowStoryEntries: null, workflowAgentOptions: null };
  if (workflowOwningPjcode === null || options.resolveProject == null) {
    return none;
  }
  let binding;
  try {
    binding = await options.resolveProject(workflowOwningPjcode);
  } catch (error) {
    console.error(
      `[/api/projects] failed to resolve the workflow-owning project "${workflowOwningPjcode}"; workflowStoryEntries and workflowAgentOptions will be null:`,
      error,
    );
    return none;
  }
  if (binding === null) {
    return none;
  }
  const storyOptions = binding.project.story?.stories ?? null;
  const agentFieldOptions = binding.project.agent?.options ?? null;
  return {
    workflowStoryEntries:
      storyOptions === null
        ? null
        : storyOptions.map((option) => ({
            storyName: option.name,
            storyOptionId: option.id,
            color: option.color,
            description: option.description,
            openItemCount: 0,
            storyViewUrl: null,
            items: [],
          })),
    workflowAgentOptions:
      agentFieldOptions === null
        ? null
        : agentFieldOptions.map((option) => ({
            id: option.id,
            name: option.name,
            color: option.color,
          })),
  };
};

type ProjectActionableCounts = {
  todoByHumanCounts: Record<string, number>;
  awaitingOwnerCounts: Record<string, number>;
  errors?: Record<string, string>;
};

const buildActionableCounts = (
  options: WebServerOptions,
): ProjectActionableCounts | null => {
  const dashboardDataDir = options.dashboardDataDir;
  if (dashboardDataDir === null) {
    return null;
  }
  const todoByHumanCounts: Record<string, number> = {};
  const awaitingOwnerCounts: Record<string, number> = {};
  const errors: Record<string, string> = {};
  for (const pjcode of options.dashboardProjectNames) {
    let row: ReturnType<typeof readProjectRowWithFreshness>['row'];
    try {
      row = readProjectRowWithFreshness(dashboardDataDir, pjcode).row;
    } catch (error) {
      console.error(
        `[/api/projects] failed to read the dashboard row for "${pjcode}":`,
        error,
      );
      errors[pjcode] = error instanceof Error ? error.message : String(error);
      continue;
    }
    todoByHumanCounts[pjcode] = row?.consoleTodoByHumanCount ?? 0;
    awaitingOwnerCounts[pjcode] = row?.consoleAwaitingOwnerCount ?? 0;
  }
  return {
    todoByHumanCounts,
    awaitingOwnerCounts,
    ...(Object.keys(errors).length > 0 ? { errors } : {}),
  };
};

const URL_READ_REQUEST_PATHS: ReadonlySet<string> = new Set([
  '/api/itembody',
  '/api/comments',
  '/api/crossreferences',
  '/api/prfiles',
  '/api/prcommits',
  '/api/relatedprs',
  '/api/issuetitle',
  '/api/pullrequeststatus',
]);

const handleReadApi = async (
  options: WebServerOptions,
  requestPath: string,
  searchParams: URLSearchParams,
): Promise<{ statusCode: number; body: unknown } | null> => {
  if (requestPath === '/api/projects') {
    const nameWithOwnerByPjcode = buildNameWithOwnerByPjcode(options);
    const disabledPjcodes: string[] = [];
    const dashboardProjectConfigDirectory =
      options.dashboardProjectConfigDirectory ?? null;
    if (dashboardProjectConfigDirectory !== null) {
      for (const pjcode of options.dashboardProjectNames) {
        const projectConfigPath = path.join(
          dashboardProjectConfigDirectory,
          `${pjcode}.config.yaml`,
        );
        try {
          const raw = fs.readFileSync(projectConfigPath, 'utf-8');
          const parsed: unknown = YAML.parse(raw);
          if (isRecord(parsed) && parsed['disabled'] === true) {
            disabledPjcodes.push(pjcode);
          }
        } catch {}
      }
    }
    const workflowOwningPjcode = resolveWorkflowOwningPjcode(
      options,
      nameWithOwnerByPjcode,
    );
    const { workflowStoryEntries, workflowAgentOptions } =
      await resolveWorkflowStoryAndAgentOptions(options, workflowOwningPjcode);
    const actionableCounts = buildActionableCounts(options);
    return {
      statusCode: 200,
      body: {
        pjcodes: options.dashboardProjectNames,
        projectUrls: options.dashboardProjectUrls ?? null,
        fleetTaskCreateUrl: options.fleetTaskCreateUrl ?? null,
        nameWithOwnerByPjcode:
          Object.keys(nameWithOwnerByPjcode).length > 0
            ? nameWithOwnerByPjcode
            : null,
        disabledPjcodes,
        workflowStoryEntries,
        workflowAgentOptions,
        actionableCounts,
        ...(options.consoleWebPush == null
          ? {}
          : { webPushVapidPublicKey: options.consoleWebPush.vapidPublicKey }),
      },
    };
  }
  if (requestPath === CONSOLE_TIMER_SETTINGS_REQUEST_PATH) {
    return handleConsoleTimerSettingsRead(options.consoleDataOutputDir);
  }
  const defaultIssueRepository = options.issueRepository ?? null;
  if (defaultIssueRepository === null) {
    return null;
  }
  const cache = options.issueTitleStateCache ?? null;
  const pullRequestStatusCache = options.pullRequestStatusCache ?? null;
  const url = searchParams.get('url');
  const takesUrl = URL_READ_REQUEST_PATHS.has(requestPath);
  if (takesUrl && url !== null && extractRepositoryReference(url) === null) {
    return {
      statusCode: 400,
      body: {
        error: 'url query parameter must be a GitHub issue or pull request URL',
      },
    };
  }
  const issueRepository =
    url === null || !takesUrl
      ? defaultIssueRepository
      : (options.resolveIssueRepository ?? (() => defaultIssueRepository))(url);
  switch (requestPath) {
    case '/api/itembody':
      return handleItemBody(issueRepository, url);
    case '/api/comments':
      return handleComments(issueRepository, url, options.attachmentOutbox);
    case '/api/crossreferences':
      return handleCrossReferences(issueRepository, url);
    case '/api/prfiles':
      return handlePrFiles(issueRepository, url);
    case '/api/prcommits':
      return handlePrCommits(issueRepository, url);
    case '/api/relatedprs':
      return handleRelatedPrs(issueRepository, url);
    case '/api/issuetitle':
      if (cache === null) {
        return null;
      }
      return handleIssueTitle(issueRepository, cache, url);
    case '/api/pullrequeststatus':
      if (pullRequestStatusCache === null) {
        return null;
      }
      return handlePullRequestStatus(
        issueRepository,
        pullRequestStatusCache,
        url,
      );
    default:
      return null;
  }
};

const operationErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  return String(error);
};

const postProcessConsoleOperationResponse = (
  response: ConsoleOperationResponse,
  body: Record<string, unknown>,
): ConsoleOperationResponse => {
  if (
    actionIdOfRequestBody(body) === null ||
    response.statusCode < 400 ||
    !isRecord(response.body) ||
    typeof response.body.rateLimitResetAt !== 'string'
  ) {
    return response;
  }
  return {
    statusCode: 429,
    body: { ...response.body, statusCode: 429 },
  };
};

const consoleOperationFailureResponse = (
  options: WebServerOptions,
  requestPath: string,
  body: Record<string, unknown>,
  error: unknown,
): ConsoleOperationResponse => {
  console.error('console operation failed', error);
  if (error instanceof GraphqlRateLimitError) {
    return { statusCode: 502, body: { error: error.message } };
  }
  if (error instanceof GitHubRateLimitError) {
    return {
      statusCode: 502,
      body: { error: error.message, rateLimitResetAt: error.rateLimitResetAt },
    };
  }
  if (options.consoleErrorReporter != null) {
    void options.consoleErrorReporter(error, requestPath, body);
  }
  return actionIdOfRequestBody(body) === null
    ? { statusCode: 502, body: { error: operationErrorMessage(error) } }
    : {
        statusCode: 500,
        body: { ok: false, error: operationErrorMessage(error) },
      };
};

const validateAcceptedConsoleAction = (
  requestPath: string,
  body: Record<string, unknown>,
): { statusCode: number; body: unknown } | null => {
  const requiredFields =
    requestPath === '/api/triage'
      ? ['action', 'issueUrl', 'projectItemId']
      : ['title', 'nameWithOwner', 'actionId'];
  for (const field of requiredFields) {
    if (typeof body[field] !== 'string' || body[field].trim().length === 0) {
      return { statusCode: 400, body: { error: `${field} is required` } };
    }
  }
  if (
    requestPath === '/api/createissue' &&
    body.storyName !== undefined &&
    typeof body.storyName !== 'string'
  ) {
    return { statusCode: 400, body: { error: 'storyName is required' } };
  }
  return null;
};

const consoleItemOperationQueues = new Map<string, Promise<void>>();
const operationQueueNamespaces = new WeakMap<object, string>();
let nextOperationQueueNamespace = 0;

const operationQueueNamespaceOf = (options: WebServerOptions): string => {
  const existing = operationQueueNamespaces.get(options);
  if (existing !== undefined) return existing;
  nextOperationQueueNamespace += 1;
  const namespace = `server-${nextOperationQueueNamespace}`;
  operationQueueNamespaces.set(options, namespace);
  return namespace;
};

const itemOperationIdentifiersOf = (
  requestPath: string,
  body: Record<string, unknown>,
): string[] => {
  const identifiers = ['projectItemId', 'itemUrl', 'issueUrl', 'url'].flatMap(
    (field) => {
      const value = body[field];
      return typeof value === 'string' && value.trim().length > 0
        ? [value]
        : [];
    },
  );
  if (requestPath === '/api/review' && typeof body.prUrl === 'string') {
    identifiers.push(body.prUrl);
  }
  if (
    (requestPath.includes('story') ||
      requestPath === '/api/sortstoriesbycolor') &&
    typeof body.pjcode === 'string'
  ) {
    identifiers.push(`story:${body.pjcode}`);
  }
  return identifiers;
};

const queueConsoleItemOperation = <T>(
  context: ConsoleOperationContext,
  requestPath: string,
  body: Record<string, unknown>,
  operation: () => Promise<T>,
): Promise<T> => {
  const identifiers = itemOperationIdentifiersOf(requestPath, body);
  if (identifiers.length === 0) return operation();
  const previous = identifiers.map(
    (identifier) =>
      consoleItemOperationQueues.get(
        `${context.operationQueueNamespace ?? 'memory'}:${identifier}`,
      ) ?? Promise.resolve(),
  );
  const queued = Promise.all(previous).then(operation);
  const lane = queued.then(
    () => undefined,
    () => undefined,
  );
  for (const identifier of identifiers) {
    const queueKey = `${context.operationQueueNamespace ?? 'memory'}:${identifier}`;
    consoleItemOperationQueues.set(queueKey, lane);
    void lane.then(() => {
      if (consoleItemOperationQueues.get(queueKey) === lane) {
        consoleItemOperationQueues.delete(queueKey);
      }
    });
  }
  return queued;
};

const dispatchOperation = (
  context: ConsoleOperationContext,
  resolveGithubToken: ((owner: string) => string) | null,
  requestPath: string,
  body: Record<string, unknown>,
): Promise<{
  statusCode: number;
  body: unknown;
  backgroundTask?: Promise<void>;
}> | null => {
  switch (requestPath) {
    case '/api/review':
      return queueConsoleItemOperation(context, requestPath, body, () =>
        handleReview(context, body),
      );
    case '/api/triage':
      return queueConsoleItemOperation(context, requestPath, body, () =>
        handleTriage(context, body),
      );
    case '/api/intmux':
      return queueConsoleItemOperation(context, requestPath, body, () =>
        handleIntmux(context, body),
      );
    case '/api/comment':
      return queueConsoleItemOperation(context, requestPath, body, () =>
        handleComment(context, body),
      );
    case '/api/reviewcomment':
      return handleReviewComment(context, body);
    case '/api/upload':
      return handleAttachmentUpload(context, body);
    case '/api/createissue':
      return queueConsoleItemOperation(context, requestPath, body, () =>
        handleCreateIssue(context, body),
      );
    case '/api/createtaskstatus':
      return handleCreateTaskStatus(context, body);
    case '/api/actionstatus':
      return handleActionStatus(context, body);
    case '/api/reorderstory':
      return handleReorderStory(context, body);
    case '/api/sortstoriesbycolor':
      return handleSortStoriesByColor(context, body);
    case '/api/addstory':
      return handleStoryAdd(context, body);
    case '/api/storycolor':
      return handleStoryColor(context, body);
    case '/api/renameissue':
      return queueConsoleItemOperation(context, requestPath, body, () =>
        handleIssueRename(context, body),
      );
    case '/api/issuebody':
      return handleIssueBodyUpdate(context, body);
    case '/api/issuecommentbody':
      return handleIssueCommentBodyUpdate(context, body);
    case '/api/deleteallcomments':
      return queueConsoleItemOperation(context, requestPath, body, () =>
        handleDeleteAllComments(context, body),
      );
    case '/api/setdependedissueurl':
      return queueConsoleItemOperation(context, requestPath, body, () =>
        handleSetDependedIssueUrl(context, body),
      );
    case '/api/deletestory':
      return handleDeleteStory(context, body);
    case '/api/renamestory':
      return handleStoryRename(context, body);
    case '/api/storydescription':
      return handleStoryUpdateDescription(context, body);
    case '/api/timer':
      return Promise.resolve(handleTimer(context, body));
    case '/api/projectsettings':
      return handleProjectMaxPreparingUpdate(context, resolveGithubToken, body);
    default:
      return null;
  }
};

const duplicateSweepersByStoreDir = new Map<string, DuplicateSweeper>();

export const resolveDuplicateSweeper = (
  options: WebServerOptions,
): DuplicateSweeper | null => {
  const storeDir =
    options.consoleActionStoreDir ?? options.consoleDataOutputDir;
  const issueRepository = options.issueRepository ?? null;
  if (storeDir === null || issueRepository === null) return null;
  const existing = duplicateSweepersByStoreDir.get(storeDir);
  if (existing !== undefined) return existing;
  const sweeper = createDuplicateSweeper({
    storeDir,
    resolveIssueRepository:
      options.resolveIssueRepository ??
      ((): IssueRepository => issueRepository),
    resumeAdoptedCreationFor: (record) =>
      adoptedCreationContinuationOf(options, record),
  });
  sweeper.resume();
  duplicateSweepersByStoreDir.set(storeDir, sweeper);
  return sweeper;
};

const creationBodyOf = (
  record: DuplicateSweepRecord,
): Record<string, unknown> | null => {
  const request = record.creationRequest;
  if (request === undefined) return null;
  return {
    pjcode: request.pjcode,
    actionId: record.actionId,
    nameWithOwner: record.nameWithOwner,
    title: record.title,
    storyName: record.requestedSettings.storyName,
    agentOptionId: record.requestedSettings.agentOptionId,
    body: request.body,
    referenceUrl: request.referenceUrl,
  };
};

const operationContextOf = (
  options: WebServerOptions,
): ConsoleOperationContext | null => {
  const issueRepository = options.issueRepository ?? null;
  const resolveProject = options.resolveProject ?? null;
  const isPjcodeConfigured = options.isPjcodeConfigured ?? null;
  if (
    issueRepository === null ||
    resolveProject === null ||
    isPjcodeConfigured === null
  ) {
    return null;
  }
  const resolveRawIssueRepository =
    options.resolveIssueRepository ?? ((): IssueRepository => issueRepository);
  const resolveIssueRepository = (url: string): IssueRepository =>
    withConsoleOperationMarkers(resolveRawIssueRepository(url));
  const resolveRawIssueRepositoryForProjectUrl =
    options.resolveIssueRepositoryForProjectUrl ?? null;
  const resolveIssueRepositoryForProjectUrl =
    resolveRawIssueRepositoryForProjectUrl === null
      ? null
      : (projectUrl: string): IssueRepository =>
          withConsoleOperationMarkers(
            resolveRawIssueRepositoryForProjectUrl(projectUrl),
          );
  const consoleDataOutputDir = options.consoleDataOutputDir;
  const nameWithOwnerByPjcode = buildNameWithOwnerByPjcode(options);
  const workflowOwningPjcode = resolveWorkflowOwningPjcode(
    options,
    nameWithOwnerByPjcode,
  );
  const rebuildConsoleLists =
    consoleDataOutputDir !== null && options.resolveProjectRepository
      ? createConsoleListsRebuilder({
          consoleDataOutputDir,
          consoleProjectConfigDirectory:
            options.dashboardProjectConfigDirectory ?? null,
          resolveProjectRepository: options.resolveProjectRepository,
          resolveIssueRepository,
          updateProjectCacheEntry: options.updateProjectCacheEntry ?? null,
        })
      : null;
  return {
    rebuildConsoleLists,
    resolveIssueRepository,
    resolveIssueRepositoryForProjectUrl,
    resolveProject,
    isPjcodeConfigured,
    resolveGithubTokenCandidates: options.resolveGithubTokenCandidates,
    isRepositoryConfigured: options.isRepositoryConfigured ?? null,
    consoleDataOutputDir,
    operationQueueNamespace: operationQueueNamespaceOf(options),
    consoleActionStoreDir: options.consoleActionStoreDir ?? null,
    attachmentOutbox: options.attachmentOutbox,
    createdIssueListingDelaysMs: options.createdIssueListingDelaysMs,
    duplicateSweeper: resolveDuplicateSweeper(options),
    issueAttachmentRepository: options.issueAttachmentRepository ?? null,
    resolveProjectRepository: options.resolveProjectRepository ?? null,
    invalidateProject: options.invalidateProject ?? null,
    updateProjectCacheEntry: options.updateProjectCacheEntry ?? null,
    patchItemIntoQueuedTab:
      consoleDataOutputDir !== null
        ? (pjcode, projectItemId, canonicalStatusName) => {
            new FileSystemConsoleTabsRepository(
              consoleDataOutputDir,
              pjcode,
            ).moveItemToQueuedTab(projectItemId, canonicalStatusName);
          }
        : null,
    workflowRepositoryNameWithOwner:
      workflowOwningPjcode !== null
        ? nameWithOwnerByPjcode[workflowOwningPjcode]
        : null,
    resolveWorkflowProjectBinding:
      workflowOwningPjcode !== null
        ? () => resolveProject(workflowOwningPjcode)
        : null,
    listProjectBindings:
      options.dashboardProjectUrls != null
        ? async () => {
            const bindings = await Promise.all(
              Object.keys(options.dashboardProjectUrls ?? {}).map((pjcode) =>
                resolveProject(pjcode),
              ),
            );
            return bindings.filter(
              (binding): binding is ConsoleProjectBinding => binding !== null,
            );
          }
        : null,
    priorAttempt: null,
  };
};

const adoptedCreationContinuationOf = (
  options: WebServerOptions,
  record: DuplicateSweepRecord,
): (() => Promise<unknown>) | undefined => {
  const body = creationBodyOf(record);
  const context = body === null ? null : operationContextOf(options);
  if (body === null || context === null) return undefined;
  return () => handleCreateIssue(context, body);
};

const pressedOperationsByServerOptions = new WeakMap<
  WebServerOptions,
  ReturnType<typeof createPressedOperationRuntime>
>();

const dispatchWorkflowIssue = (
  options: WebServerOptions,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> | null => {
  if (options.issueRepository == null) return null;
  const repository =
    typeof body.nameWithOwner === 'string' &&
    /^[\w.-]+\/[\w.-]+$/.test(body.nameWithOwner)
      ? (options.resolveIssueRepository?.(
          `https://github.com/${body.nameWithOwner}/issues/0`,
        ) ?? options.issueRepository)
      : options.issueRepository;
  return handleCreateWorkflowIssue(
    withConsoleOperationMarkers(repository),
    body,
    options.isRepositoryConfigured ?? null,
  );
};

const dispatchPressedOperationReplay = async (
  options: WebServerOptions,
  requestPath: string,
  body: Record<string, unknown>,
): Promise<ConsoleOperationResponse> => {
  const context = operationContextOf(options);
  const dispatch =
    requestPath === '/api/createworkflowissue'
      ? dispatchWorkflowIssue(options, body)
      : context === null
        ? null
        : dispatchOperation(
            {
              ...context,
              actionOnceClaimed: true,
              priorAttempt:
                typeof body.actionId === 'string'
                  ? readStoredActionRecordFor(context, body.actionId)
                  : null,
            },
            options.resolveGithubToken ?? null,
            requestPath,
            body,
          );
  if (dispatch === null)
    throw new Error('Queued console operation is unavailable');
  return dispatch;
};

const pressedOperationComparisonOf = (
  options: WebServerOptions,
): ConsolePressedOperationComparison | undefined => {
  const context = operationContextOf(options);
  if (context === null) return undefined;
  return createConsolePressedOperationComparison({
    resolveIssueRepository: context.resolveIssueRepository,
    resolveProject: context.resolveProject,
    readLiveProject: async (project) =>
      (await context
        .resolveProjectRepository?.(project.url)
        .getProject(project.id)) ?? null,
    readMaxPreparingIssuesCount: async (project) => {
      const owner = extractProjectOwner(project.url);
      const readme =
        owner === null || !options.resolveGithubToken
          ? null
          : await fetchProjectReadme(
              project.url,
              options.resolveGithubToken(owner),
            );
      return readme === null
        ? null
        : (parseProjectReadmeConfig(readme, project.url)
            .maximumPreparingIssuesCount ?? null);
    },
    log: console.log,
  });
};

const pressedOperationPaths = new Set([
  ...CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS,
  '/api/reviewcomment',
  '/api/issuebody',
  '/api/issuecommentbody',
  '/api/projectsettings',
]);

type DrainOperation = { done: Promise<void> };
type DrainState = { draining: boolean; operations: Set<DrainOperation> };
const drainStates = new WeakMap<WebServerOptions, DrainState>();
const serverDrainStates = new WeakMap<http.Server, DrainState>();

const handleOperationApi = async (
  options: WebServerOptions,
  requestPath: string,
  body: Record<string, unknown>,
  receipt: ConsoleActionReceiptTracker | null = null,
  pressed?: ReturnType<typeof createPressedOperationRuntime>,
): Promise<{ statusCode: number; body: unknown } | null> => {
  const startedAt = Date.now();
  let statusCode = 404;
  try {
    if (requestPath === CONSOLE_TIMER_SETTINGS_REQUEST_PATH) {
      const result = handleConsoleTimerSettingsSave(
        options.consoleDataOutputDir,
        options.isPjcodeConfigured ?? null,
        body,
      );
      statusCode = result.statusCode;
      return result;
    }
    const issueRepository = options.issueRepository ?? null;
    if (requestPath === '/api/createworkflowissue') {
      if (issueRepository === null) {
        return null;
      }
      try {
        const dispatch = async () => {
          const pending = dispatchWorkflowIssue(options, body);
          if (pending === null)
            throw new Error('Issue repository is unavailable');
          return pending;
        };
        const result =
          pressed === undefined
            ? await runWithoutRateLimitWait(dispatch)
            : await pressed.run(requestPath, body, dispatch);
        statusCode = result.statusCode;
        return result;
      } catch (error) {
        console.error('console operation failed', error);
        if (error instanceof GraphqlRateLimitError) {
          statusCode = 502;
          return { statusCode, body: { error: error.message } };
        }
        if (error instanceof GitHubRateLimitError) {
          statusCode = 502;
          return {
            statusCode,
            body: {
              error: error.message,
              rateLimitResetAt: error.rateLimitResetAt,
            },
          };
        }
        if (options.consoleErrorReporter != null) {
          void options.consoleErrorReporter(error, requestPath, body);
        }
        statusCode = 502;
        return {
          statusCode,
          body: {
            error:
              error instanceof Error && error.message.length > 0
                ? error.message
                : String(error),
          },
        };
      }
    }
    const context = operationContextOf(options);
    if (context === null) {
      return null;
    }
    if (requestPath === '/api/actionstatus') {
      const result =
        (pressed?.isDependent(body.actionId)
          ? pressed.status(body.actionId)
          : null) ?? (await handleActionStatus(context, body));
      statusCode = result.statusCode;
      return result;
    }
    const drainState = drainStates.get(options);
    if (drainState?.draining === true)
      return {
        statusCode: 503,
        body: { ok: false, error: 'The console server is stopping.' },
      };
    let accepted: ReturnType<NonNullable<typeof pressed>['accept']> | undefined;
    const executeOperation = (): Promise<ConsoleOperationResponse | null> =>
      runConsoleOperationOnce(context, body.actionId, (attemptContext) => {
        const dispatch = () =>
          dispatchOperation(
            attemptContext,
            options.resolveGithubToken ?? null,
            requestPath,
            body,
          );
        const dispatched = pressedOperationPaths.has(requestPath)
          ? pressed === undefined
            ? runWithoutRateLimitWait(dispatch)
            : pressed.run(
                requestPath,
                body,
                async () => {
                  const pending = dispatch();
                  if (pending === null)
                    throw new Error('Pressed operation is unavailable');
                  return pending;
                },
                accepted,
              )
          : dispatch();
        return (
          dispatched
            ?.catch((error: unknown) =>
              consoleOperationFailureResponse(
                options,
                requestPath,
                body,
                error,
              ),
            )
            .then((response) => {
              const result = postProcessConsoleOperationResponse(
                response,
                body,
              );
              if (result.statusCode >= 400 && result.statusCode < 500) {
                const errorMsg =
                  typeof result.body === 'object' &&
                  result.body !== null &&
                  'error' in result.body
                    ? String(result.body.error)
                    : String(result.body);
                console.warn(
                  `${new Date().toISOString()} console operation validation failure: path=${requestPath} status=${result.statusCode} error=${errorMsg}`,
                );
              }
              return result;
            }) ?? null
        );
      });
    if (
      CONSOLE_ACTION_ACCEPTS_IN_PROGRESS_PATHS.has(requestPath) &&
      actionIdOfRequestBody(body) !== null &&
      body.acceptsInProgress === true
    ) {
      if (requestPath === '/api/triage' || requestPath === '/api/createissue') {
        const validationFailure = validateAcceptedConsoleAction(
          requestPath,
          body,
        );
        if (validationFailure !== null) return validationFailure;
      }
      const acceptedId = actionIdOfRequestBody(body);
      const reserved =
        acceptedId !== null && reserveConsoleOperation(context, acceptedId);
      if (!reserved) {
        const current = await handleActionStatus(context, {
          actionId: body.actionId,
        });
        if (actionStateOf(current.body) === 'in_progress') {
          return {
            statusCode: 200,
            body: { ok: true, state: 'in_progress', actionId: body.actionId },
          };
        }
        if (
          actionStateOf(current.body) === 'completed' &&
          isRecord(current.body) &&
          'result' in current.body
        ) {
          return {
            statusCode: 200,
            body: current.body.result,
          };
        }
      }
      if (drainStates.get(options)?.draining === true)
        return {
          statusCode: 503,
          body: { ok: false, error: 'The console server is stopping.' },
        };
      accepted = pressed?.accept(requestPath, body);
      if (acceptedId !== null) {
        pressed?.running.set(acceptedId, {
          id: acceptedId,
          issueUrl: consoleOperationIssueUrlOf(body),
          acceptedAt: new Date(Date.now()).toISOString(),
        });
      }
      const operation = executeOperation()
        .then(async (result) => {
          if (result === null) return;
          const writeCompletion = async (): Promise<void> => {
            try {
              await result.backgroundTask;
              receipt?.writeCompleted(
                result.statusCode,
                result.statusCode >= 400 ||
                  (isRecord(result.body) && result.body.ok === false),
              );
            } catch (error: unknown) {
              console.error(
                '[console-operation] background task failed:',
                error,
              );
              receipt?.writeCompleted(500, true);
            }
          };
          await writeCompletion();
        })
        .catch((error: unknown) => {
          console.error(
            '[console-operation] accepted operation failed:',
            error,
          );
          receipt?.writeCompleted(500, true);
        })
        .finally(() => {
          if (acceptedId !== null) pressed?.running.delete(acceptedId);
        });
      if (drainState !== undefined) {
        const entry: DrainOperation = { done: operation };
        drainState.operations.add(entry);
        void operation.finally(() => drainState.operations.delete(entry));
      }
      return {
        statusCode: 200,
        body: { ok: true, state: 'in_progress', actionId: body.actionId },
      };
    }
    try {
      const pending = executeOperation();
      if (drainState !== undefined) {
        const entry: DrainOperation = {
          done: pending
            .then(async (result) => {
              await result?.backgroundTask;
            })
            .catch(() => undefined),
        };
        drainState.operations.add(entry);
        void entry.done.finally(() => drainState.operations.delete(entry));
      }
      const dispatched = await pending;
      if (dispatched === null) {
        return null;
      }
      const result = dispatched;
      if (result.backgroundTask !== undefined) {
        void result.backgroundTask.catch((error: unknown) =>
          console.error('[console-operation] background task failed:', error),
        );
      }
      statusCode = result.statusCode;
      return result;
    } catch (error) {
      const result = postProcessConsoleOperationResponse(
        consoleOperationFailureResponse(options, requestPath, body, error),
        body,
      );
      statusCode = result.statusCode;
      return result;
    }
  } finally {
    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs > CONSOLE_OPERATION_SLOW_LOG_MS) {
      console.warn(
        `${new Date().toISOString()} console operation slow: path=${requestPath} elapsedMs=${elapsedMs} status=${statusCode}`,
      );
    }
  }
};

const serveFlatInTmuxFile = (
  options: WebServerOptions,
  response: http.ServerResponse,
  requestPath: string,
): void => {
  if (options.inTmuxDataDir === null) {
    sendNotFound(response);
    return;
  }
  const filePath = resolveFlatInTmuxFilePath(
    options.inTmuxDataDir,
    requestPath,
  );
  const content = filePath === null ? null : readStaticFile(filePath);
  if (filePath === null || content === null) {
    sendNotFound(response);
    return;
  }
  response.writeHead(200, {
    'Content-Type': contentTypeForPath(filePath),
    'Cache-Control': 'no-store',
    'Content-Length': String(content.length),
  });
  response.end(content);
};

const removeOwnerCallFile = (
  options: WebServerOptions,
  response: http.ServerResponse,
  requestPath: string,
): void => {
  if (options.inTmuxDataDir === null) {
    sendNotFound(response);
    return;
  }
  const filePath = resolveFlatInTmuxFilePath(
    options.inTmuxDataDir,
    requestPath,
  );
  if (filePath === null) {
    sendNotFound(response);
    return;
  }
  fs.rmSync(filePath, { force: true });
  response.writeHead(204, {
    'Cache-Control': 'no-store',
  });
  response.end();
};

const LIVE_SESSIONS_REQUEST_PATH = '/api/live/sessions';
export const CONNECTIVITY_PROBE_REQUEST_PATH = '/api/connectivity';

const voiceConsoleLogError = (message: string): void => {
  console.error(message);
};

const voiceConsoleEnvironment: VoiceConsoleBackendEnvironment = {
  resolveFleetConfigFilePath,
  loadSelectionSettings: loadLiveSessionOauthTokenSelectionSettings,
  resolveTokenListJsonPath,
  resolveCacheDirectory,
  readNowEpochSeconds: () => Date.now() / 1000,
  ensureProxyRunning,
  proxyPort: PROXY_PORT,
  effortFlagSupported: createClaudeEffortFlagSupportCheck(
    runClaudeHelp,
    voiceConsoleLogError,
  ),
  baseEnv: process.env,
  spawn: createClaudeChildSpawn(),
  logError: voiceConsoleLogError,
};

const attachVoiceConsoleSideband = async (
  options: WebServerOptions,
  sessionId: string,
): Promise<void> => {
  const sideband = options.liveSessionSideband ?? null;
  if (sideband === null) {
    return;
  }
  await attachVoiceConsoleBackendWithEnvironment({
    sideband,
    sessionId,
    environment: voiceConsoleEnvironment,
    newEventId: randomUUID,
    logError: voiceConsoleLogError,
  });
};

const closeLiveSessionAfterSidebandFailure = async (
  options: WebServerOptions,
  sessionId: string,
  sidebandMessage: string,
): Promise<void> => {
  const closer = options.liveSessionCloser ?? null;
  if (closer === null) {
    console.error(
      `live session ${sessionId} has no closer; it stays open after the sideband failure: ${sidebandMessage}`,
    );
    return;
  }
  try {
    await closer.close(sessionId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `live session ${sessionId} could not be closed after the sideband failure: ${message}`,
    );
  }
};

const handleLiveSessionCreate = async (
  options: WebServerOptions,
  liveSessionRepository: LiveSessionRepository,
  request: http.IncomingMessage,
  response: http.ServerResponse,
): Promise<void> => {
  const mediaType = (request.headers['content-type'] ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const sdpOfferBody = await readBoundedRequestBody(
    request,
    options.requestBodyMaxBytes,
  );
  if (!sdpOfferBody.ok) {
    sendRequestBodyTooLarge(response);
    return;
  }
  const sdpOffer = sdpOfferBody.raw;
  if (mediaType !== 'application/sdp' || sdpOffer.trim() === '') {
    sendJson(response, 400, { error: 'sdp_offer_required' });
    return;
  }
  const result = await liveSessionRepository.createFromSdpOffer(sdpOffer);
  if (result.type === 'created') {
    try {
      await attachVoiceConsoleSideband(options, result.sessionId);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'voice console sideband failed';
      console.error(
        `voice console sideband could not attach to live session ${result.sessionId}: ${message}`,
      );
      await closeLiveSessionAfterSidebandFailure(
        options,
        result.sessionId,
        message,
      );
      sendJson(response, 502, {
        error: 'voice_console_sideband_failed',
        message,
      });
      return;
    }
    response.writeHead(201, {
      'Content-Type': 'application/sdp',
      'Cache-Control': 'no-store',
    });
    response.end(result.sdpAnswer);
    return;
  }
  if (result.type === 'apiKeyMissing') {
    sendJson(response, 503, { error: 'openai_api_key_missing' });
    return;
  }
  sendJson(response, 502, {
    error: 'openai_live_session_failed',
    status: result.status,
    message: result.message,
  });
};

const handleTokenedRequest = async (
  options: WebServerOptions,
  request: http.IncomingMessage,
  response: http.ServerResponse,
  requestPath: string,
  searchParams: URLSearchParams,
  secure: boolean,
): Promise<void> => {
  const method = (request.method ?? 'GET').toUpperCase();

  if (requestPath.startsWith('/api/')) {
    if (
      requestPath === '/api/web-push-subscriptions' &&
      method === 'PUT' &&
      options.consoleWebPush != null &&
      options.consoleDataOutputDir !== null
    ) {
      const store = getConsoleWebPushSubscriptionStore({
        optionsKey: options,
        dataDirectory: options.consoleDataOutputDir,
        actionStoreDirectory: options.consoleActionStoreDir,
      });
      const syncService = options.consoleSyncService;
      if (syncService === undefined) {
        sendJson(response, 500, { error: 'console sync service unavailable' });
        return;
      }
      await handleConsoleWebPushSubscriptionRequest({
        request,
        response,
        readBody: readConsoleWebPushSubscriptionBody,
        sendJson,
        store,
        dataDirectory: options.consoleDataOutputDir,
        projectCodes: options.dashboardProjectNames,
        readLists: syncService.readLists.bind(syncService),
      });
      return;
    }
    if (requestPath === CLIENT_DIAGNOSTICS_REQUEST_PATH && method === 'POST') {
      await handleClientDiagnosticsPost(request, response);
      return;
    }
    if (requestPath === LIVE_SESSIONS_REQUEST_PATH && method === 'POST') {
      if (options.liveSessionRepository == null) {
        sendNotFound(response);
        return;
      }
      const responseClosed =
        secure && request.httpVersionMajor === 2
          ? new Promise<void>((resolve) => response.once('close', resolve))
          : null;
      const pending = handleLiveSessionCreate(
        options,
        options.liveSessionRepository,
        request,
        response,
      );
      const drainState = drainStates.get(options);
      if (drainState !== undefined && responseClosed !== null) {
        const done = Promise.all([
          pending.catch(() => undefined),
          responseClosed,
        ]).then(() => undefined);
        const entry = { done };
        drainState.operations.add(entry);
        void done.then(() => drainState.operations.delete(entry));
      }
      await pending;
      return;
    }
    if (method === 'GET') {
      if (requestPath === '/api/unwritten') {
        sendJson(response, 200, {
          operations:
            pressedOperationsByServerOptions.get(options)?.list() ?? [],
        });
        return;
      }
      if (requestPath === IMAGE_PROXY_REQUEST_PATH) {
        await handleImageProxy(options, request, response, searchParams);
        return;
      }
      if (requestPath === ATTACHMENT_KIND_REQUEST_PATH) {
        await handleAttachmentKind(options, response, searchParams);
        return;
      }
      if (requestPath === ATTACHMENT_MEDIA_REQUEST_PATH) {
        await handleAttachmentMedia(options, request, response, searchParams);
        return;
      }
      if (requestPath === LOCAL_ATTACHMENT_REQUEST_PATH) {
        await handleLocalAttachment(options, response, searchParams);
        return;
      }
      if (requestPath === CONNECTIVITY_PROBE_REQUEST_PATH) {
        sendJson(response, 200, { ok: true });
        return;
      }
      if (requestPath === '/api/projectreadmeconfig') {
        const projectReadmeResult = await handleProjectReadmeConfig(
          options.resolveProject ?? null,
          options.resolveGithubToken ?? null,
          searchParams.get('pjcode'),
        );
        await sendReadApiJsonResponse(
          request,
          response,
          projectReadmeResult.statusCode,
          projectReadmeResult.body,
        );
        return;
      }
      const readResult = await handleReadApi(
        options,
        requestPath,
        searchParams,
      );
      if (readResult === null) {
        sendNotFound(response);
        return;
      }
      await sendReadApiJsonResponse(
        request,
        response,
        readResult.statusCode,
        readResult.body,
      );
      return;
    }
    if (method === 'POST') {
      const requestBody = await readBoundedRequestBody(
        request,
        options.requestBodyMaxBytes,
      );
      if (!requestBody.ok) {
        sendRequestBodyTooLarge(response);
        return;
      }
      const parsedBody = parseRequestBody(requestBody.raw);
      if (parsedBody === null) {
        sendJson(response, 400, { error: 'invalid JSON body' });
        return;
      }
      const predecessorActionId =
        request.headers['x-console-predecessor-action-id'];
      if (
        typeof predecessorActionId === 'string' &&
        predecessorActionId.length > 0
      )
        parsedBody.predecessorActionId = predecessorActionId;
      if (requestPath === CONSOLE_STATUS_CHANGE_PATH) {
        const urls = parseStatusChangeUrls(parsedBody);
        if (urls === null) {
          sendJson(response, 400, { error: 'invalid status change body' });
          return;
        }
        sendJson(response, 202, { accepted: urls.length });
        if (options.statusChangeProcessor !== undefined)
          void options.statusChangeProcessor.submit(urls, 'api');
        return;
      }
      const actionId = actionIdOfRequestBody(parsedBody);
      const receipt =
        actionId === null
          ? null
          : startConsoleActionReceipt({
              actionId,
              route: requestPath,
              response,
              write: (line) => console.log(line),
              now: () => new Date(),
            });
      try {
        const operationResult = await handleOperationApi(
          options,
          requestPath,
          parsedBody,
          receipt,
          pressedOperationsByServerOptions.get(options),
        );
        if (operationResult === null) {
          sendNotFound(response);
          return;
        }
        sendJson(response, operationResult.statusCode, operationResult.body);
        return;
      } finally {
        receipt?.finish();
      }
    }
    sendNotFound(response);
    return;
  }

  if (requestPath.startsWith(FLAT_IN_TMUX_PREFIX)) {
    if (method === 'GET') {
      serveFlatInTmuxFile(options, response, requestPath);
      return;
    }
    if (method === 'DELETE' && isOwnerCallFileRequestPath(requestPath)) {
      removeOwnerCallFile(options, response, requestPath);
      return;
    }
    sendNotFound(response);
    return;
  }

  if (method === 'GET') {
    const consoleSyncSegments = requestPath.split('/').filter(Boolean);
    if (
      consoleSyncSegments.length === 4 &&
      consoleSyncSegments[0] === 'projects' &&
      consoleSyncSegments[2] === 'lists' &&
      consoleSyncSegments[3] === 'stream'
    ) {
      const syncService = options.consoleSyncService;
      if (options.consoleDataOutputDir === null || syncService === undefined) {
        sendJson(response, 500, { error: 'Console sync is unavailable' });
        return;
      }
      const sinceParameter = searchParams.get('since');
      const since = sinceParameter === null ? null : Number(sinceParameter);
      openConsoleListStream({
        response,
        pjcode: consoleSyncSegments[1],
        since,
        dataDirectory: options.consoleDataOutputDir,
        syncService,
        browserKey: `${request.socket.remoteAddress ?? ''}\u0000${String(request.headers['user-agent'] ?? '')}`,
      });
      return;
    }
    if (
      consoleSyncSegments.length === 3 &&
      consoleSyncSegments[0] === 'projects' &&
      (consoleSyncSegments[2] === 'lists' ||
        consoleSyncSegments[2] === 'details') &&
      options.consoleDataOutputDir !== null
    ) {
      const syncService = options.consoleSyncService;
      if (syncService === undefined) {
        sendJson(response, 500, { error: 'Console sync is unavailable' });
        return;
      }
      const pjcode = consoleSyncSegments[1];
      options.recordConsoleListRequest?.(pjcode);
      const sinceParameter = searchParams.get('since');
      const since = sinceParameter === null ? null : Number(sinceParameter);
      try {
        const result =
          consoleSyncSegments[2] === 'lists'
            ? syncService.readLists(options.consoleDataOutputDir, pjcode, since)
            : syncService.readDetails(
                options.consoleDataOutputDir,
                pjcode,
                since,
                Number(searchParams.get('offset') ?? 0),
                Number(
                  searchParams.get('limit') ?? CONSOLE_SYNC_DEFAULT_PAGE_LIMIT,
                ),
              );
        if (result.kind === 'invalid') {
          sendJson(response, 400, { error: result.message });
          return;
        }
        await sendConsoleSyncResponse(
          request,
          response,
          JSON.stringify(result.body),
          result.oversized ? { 'X-Console-Oversized': '1' } : {},
        );
      } catch {
        sendJson(response, 500, {
          error: 'Console sync source is unavailable',
        });
      }
      return;
    }
    const dataRoute = parseConsoleDataRoute(requestPath);
    if (dataRoute !== null && options.consoleDataOutputDir !== null) {
      const dataResponse = buildConsoleDataResponse(
        options.consoleDataOutputDir,
        dataRoute,
      );
      await sendDataResponse(
        request,
        response,
        dataResponse.statusCode,
        dataResponse.contentType,
        dataResponse.body,
      );
      return;
    }
  }

  sendNotFound(response);
};

const dashboardComposeRequest = (
  options: WebServerOptions,
  requestPath: string,
): DashboardComposeWorkerRequest => ({
  dashboardDataDir: options.dashboardDataDir,
  dashboardProjectNames: options.dashboardProjectNames,
  consoleDataOutputDir: options.consoleDataOutputDir,
  dashboardDir: options.dashboardDir,
  requestPath,
});

export const resolveDashboardContent = (
  options: WebServerOptions,
  requestPath: string,
): Buffer | null =>
  computeDashboardContent(dashboardComposeRequest(options, requestPath));

const dashboardComposeRunners = new WeakMap<
  WebServerOptions,
  (request: DashboardComposeWorkerRequest) => Promise<Buffer | null>
>();

export const handleWebRequest = async (
  options: WebServerOptions,
  request: http.IncomingMessage,
  response: http.ServerResponse,
  secure = false,
  redirectQueryToken = true,
  dashboardComposeRunner = runDashboardComposeInWorker,
): Promise<void> => {
  try {
    response.setHeader(
      CONSOLE_VERSION_HEADER,
      resolveConsoleBundleVersion(options.uiDistDir),
    );
  } catch (error) {
    console.error('console bundle version unavailable', error);
  }
  let requestUrl: URL;
  try {
    requestUrl = new URL(request.url ?? '/', 'http://localhost');
  } catch {
    sendBadRequest(response);
    return;
  }
  const requestPath = requestUrl.pathname;

  if (hasDotSegment(requestPath)) {
    sendNotFound(response);
    return;
  }

  if (requestPath === DASHBOARD_REQUEST_PATH) {
    const method = (request.method ?? 'GET').toUpperCase();
    if (method !== 'GET') {
      sendNotFound(response);
      return;
    }
    const authorization = authorizeConsoleRequest({
      accessToken: options.accessToken,
      previousAccessToken: options.previousAccessToken ?? null,
      previousAccessTokens: options.previousAccessTokens,
      consoleAccessTokenReplacementRecord:
        currentConsoleAccessTokenReplacementRecord(options),
      onPreviousAccepted: (tokenSha256) =>
        options.consoleAccessTokenReplacementStore?.recordAcceptance(
          tokenSha256,
        ),
      revokedConsoleAccessTokenSha256: options.revokedConsoleAccessTokenSha256,
      secure,
      now: new Date(),
      queryToken: requestUrl.searchParams.get('k'),
      headerToken: request.headers[CONSOLE_TOKEN_HEADER],
      cookieToken: extractCookieToken(request.headers.cookie, secure),
    });
    if (authorization.outcome === 'rejected') {
      logRejectedConsoleAccessToken(
        request,
        requestUrl,
        options,
        requestUrl.searchParams.get('k'),
        request.headers[CONSOLE_TOKEN_HEADER],
        extractCookieToken(request.headers.cookie, secure),
      );
      sendUnauthorized(response);
      return;
    }
    handoffCurrentAccessToken(
      options,
      request,
      response,
      requestUrl,
      authorization,
    );
    const dashboardContent = await dashboardComposeRunner(
      dashboardComposeRequest(options, requestPath),
    );
    if (dashboardContent === null) {
      sendNotFound(response);
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': String(dashboardContent.length),
      ...(authorization.outcome === 'previous' && authorization.handoff
        ? { 'Set-Cookie': buildTokenCookie(options.accessToken, true) }
        : {}),
    });
    response.end(dashboardContent);
    return;
  }

  if (
    requestPath === ATTACHMENT_KIND_REQUEST_PATH ||
    requestPath === ATTACHMENT_MEDIA_REQUEST_PATH
  ) {
    const authorization = authorizeConsoleRequest({
      accessToken: options.accessToken,
      previousAccessToken: options.previousAccessToken ?? null,
      previousAccessTokens: options.previousAccessTokens,
      consoleAccessTokenReplacementRecord:
        currentConsoleAccessTokenReplacementRecord(options),
      onPreviousAccepted: (tokenSha256) =>
        options.consoleAccessTokenReplacementStore?.recordAcceptance(
          tokenSha256,
        ),
      revokedConsoleAccessTokenSha256: options.revokedConsoleAccessTokenSha256,
      secure,
      now: new Date(),
      queryToken: requestUrl.searchParams.get('k'),
      headerToken: request.headers[CONSOLE_TOKEN_HEADER],
      cookieToken: extractCookieToken(request.headers.cookie, secure),
    });
    if (authorization.outcome === 'rejected') {
      logRejectedConsoleAccessToken(
        request,
        requestUrl,
        options,
        requestUrl.searchParams.get('k'),
        request.headers[CONSOLE_TOKEN_HEADER],
        extractCookieToken(request.headers.cookie, secure),
      );
      sendUnauthorized(response);
      return;
    }
    handoffCurrentAccessToken(
      options,
      request,
      response,
      requestUrl,
      authorization,
    );
    if ((request.method ?? 'GET').toUpperCase() === 'GET') {
      await handleTokenedRequest(
        options,
        request,
        response,
        requestPath,
        requestUrl.searchParams,
        secure,
      );
      return;
    }
    sendNotFound(response);
    return;
  }

  if (requiresToken(requestPath)) {
    const authorization = authorizeConsoleRequest({
      accessToken: options.accessToken,
      previousAccessToken: options.previousAccessToken ?? null,
      previousAccessTokens: options.previousAccessTokens,
      consoleAccessTokenReplacementRecord:
        currentConsoleAccessTokenReplacementRecord(options),
      onPreviousAccepted: (tokenSha256) =>
        options.consoleAccessTokenReplacementStore?.recordAcceptance(
          tokenSha256,
        ),
      revokedConsoleAccessTokenSha256: options.revokedConsoleAccessTokenSha256,
      secure,
      now: new Date(),
      queryToken: requestUrl.searchParams.get('k'),
      headerToken: request.headers[CONSOLE_TOKEN_HEADER],
      cookieToken: extractCookieToken(request.headers.cookie, secure),
    });
    if (authorization.outcome === 'rejected') {
      logRejectedConsoleAccessToken(
        request,
        requestUrl,
        options,
        requestUrl.searchParams.get('k'),
        request.headers[CONSOLE_TOKEN_HEADER],
        extractCookieToken(request.headers.cookie, secure),
      );
      sendUnauthorized(response);
      return;
    }
    handoffCurrentAccessToken(
      options,
      request,
      response,
      requestUrl,
      authorization,
    );
    await handleTokenedRequest(
      options,
      request,
      response,
      requestPath,
      requestUrl.searchParams,
      secure,
    );
    return;
  }

  if (
    requestPath === '/' ||
    requestPath === '/index.html' ||
    isConsoleAppRoute(requestPath)
  ) {
    const queryToken = requestUrl.searchParams.get('k');
    if (redirectQueryToken && queryToken !== null && queryToken.length > 0) {
      const authorization = authorizeConsoleRequest({
        accessToken: options.accessToken,
        previousAccessToken: options.previousAccessToken ?? null,
        previousAccessTokens: options.previousAccessTokens,
        consoleAccessTokenReplacementRecord:
          currentConsoleAccessTokenReplacementRecord(options),
        onPreviousAccepted: (tokenSha256) =>
          options.consoleAccessTokenReplacementStore?.recordAcceptance(
            tokenSha256,
          ),
        revokedConsoleAccessTokenSha256:
          options.revokedConsoleAccessTokenSha256,
        secure,
        now: new Date(),
        queryToken,
        headerToken: undefined,
        cookieToken: null,
      });
      handoffCurrentAccessToken(
        options,
        request,
        response,
        requestUrl,
        authorization,
      );
      const cookieToken =
        authorization.outcome === 'rejected'
          ? null
          : authorization.outcome === 'previous'
            ? authorization.handoff
              ? options.accessToken
              : null
            : queryToken;
      redirectStrippingToken(response, requestUrl, cookieToken, secure);
      return;
    }
    await serveIndexHtml(options, request, response);
    return;
  }

  const staticFilePath = resolveStaticFilePath(options.uiDistDir, requestPath);
  if (staticFilePath === null) {
    sendNotFound(response);
    return;
  }
  let staticContent = readStaticFile(staticFilePath);
  if (staticContent === null) {
    sendNotFound(response);
    return;
  }
  if (
    options.consoleCachedFirstNavigationEnabled === true &&
    requestPath === '/sw.js'
  ) {
    staticContent = Buffer.concat([
      Buffer.from(
        'self.__CONSOLE_FEATURE_FLAGS__ = {"consoleCachedFirstNavigation":true};\n',
      ),
      staticContent,
    ]);
  }
  applyStaticFileHeaders(requestPath, request, response);
  const compressible = isCompressibleStaticAssetPath(staticFilePath);
  const cacheControl =
    isContentHashedAssetPath(requestPath) ||
    isVersionedMermaidFrameRequest(requestPath, requestUrl.searchParams)
      ? 'public, max-age=31536000, immutable'
      : 'no-store';
  if (!compressible) {
    response.writeHead(200, {
      'Content-Type': contentTypeForPath(staticFilePath),
      'Cache-Control': cacheControl,
    });
    response.end(staticContent);
    return;
  }
  const assetResponse = await buildStaticAssetResponseBody({
    filePath: staticFilePath,
    content: staticContent,
    acceptEncoding: request.headers['accept-encoding'],
  });
  response.writeHead(200, {
    'Content-Type': contentTypeForPath(staticFilePath),
    'Cache-Control': cacheControl,
    Vary: varyWithAcceptEncoding(response.getHeader('Vary')),
    ...(assetResponse.encoding === 'identity'
      ? {}
      : { 'Content-Encoding': assetResponse.encoding }),
    'Content-Length': String(assetResponse.body.length),
  });
  response.end(assetResponse.body);
};

const sendInternalServerError = (response: http.ServerResponse): void => {
  if (response.headersSent) {
    response.end();
    return;
  }
  response.writeHead(500, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end('Internal Server Error');
};

const CONSOLE_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob: https://github.com https://*.githubusercontent.com",
  "media-src 'self' blob: https://github.com https://*.githubusercontent.com",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const CONSOLE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': CONSOLE_CONTENT_SECURITY_POLICY,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Permitted-Cross-Domain-Policies': 'none',
  'Permissions-Policy':
    'camera=(), geolocation=(), microphone=(), payment=(), usb=(), serial=(), accelerometer=(), gyroscope=(), magnetometer=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const CONSOLE_SCRIPT_SOURCES = "script-src 'self'";

const buildConsoleContentSecurityPolicy = (uiDistDir: string): string => {
  const mermaidFrameScriptSource = readMermaidFrameScriptHashSource(uiDistDir);
  const mermaidFrameScriptSources =
    mermaidFrameScriptSource === null
      ? []
      : [readMermaidFrameReceiverScriptHashSource(), mermaidFrameScriptSource];
  const scriptHashSources = [
    ...mermaidFrameScriptSources,
    ...readConsoleIndexScriptHashSources(uiDistDir),
  ];
  return CONSOLE_CONTENT_SECURITY_POLICY.replace(
    CONSOLE_SCRIPT_SOURCES,
    [CONSOLE_SCRIPT_SOURCES, ...scriptHashSources].join(' '),
  );
};

const applyConsoleSecurityHeaders = (
  response: http.ServerResponse,
  uiDistDir: string,
): void => {
  for (const [name, value] of Object.entries(CONSOLE_SECURITY_HEADERS)) {
    response.setHeader(name, value);
  }
  response.setHeader(
    'Content-Security-Policy',
    buildConsoleContentSecurityPolicy(uiDistDir),
  );
};

const MERMAID_FRAME_PATH = '/mermaid-frame.html';
const MERMAID_FRAME_SCRIPT_PATH = '/assets/mermaid-frame.js';
const MERMAID_FRAME_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  'img-src data:',
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

const varyWithAcceptEncoding = (
  existing: http.OutgoingHttpHeader | undefined,
): string =>
  existing === undefined
    ? 'Accept-Encoding'
    : `${String(existing)}, Accept-Encoding`;

const applyStaticFileHeaders = (
  requestPath: string,
  request: http.IncomingMessage,
  response: http.ServerResponse,
): void => {
  if (requestPath === MERMAID_FRAME_PATH) {
    response.setHeader(
      'Content-Security-Policy',
      MERMAID_FRAME_CONTENT_SECURITY_POLICY,
    );
    response.setHeader('X-Frame-Options', 'SAMEORIGIN');
  }
  if (requestPath === MERMAID_FRAME_SCRIPT_PATH) {
    response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    response.setHeader('Vary', 'Origin');
    if (request.headers.origin === 'null') {
      response.setHeader('Access-Control-Allow-Origin', '*');
    }
  }
};

const byteLengthOfResponseChunk = (
  chunk: unknown,
  encoding: BufferEncoding | undefined,
): number => {
  if (typeof chunk === 'string') return Buffer.byteLength(chunk, encoding);
  if (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array) {
    return chunk.byteLength;
  }
  return 0;
};

const createConsoleRequestLogHandler =
  (listener: ConsoleHttpRequestListener): ConsoleHttpRequestListener =>
  (request, response) => {
    const startedAt = new Date();
    const remoteAddress = request.socket.remoteAddress;
    const monotonicStartedAt = process.hrtime.bigint();
    let bytesSent = 0;
    let accessLogWritten = false;
    const logRequest = (outcome: 'completed' | 'aborted'): void => {
      if (accessLogWritten) return;
      accessLogWritten = true;
      try {
        console.info(
          formatConsoleRequestLogLine({
            startedAt,
            method: request.method ?? '',
            pathname: redactConsoleRequestLogPathname(
              new URL(request.url ?? '/', 'http://localhost').pathname,
            ),
            statusCode:
              outcome === 'aborted' && !response.headersSent
                ? null
                : response.statusCode,
            bytesSent,
            durationMs: Math.round(
              Number(process.hrtime.bigint() - monotonicStartedAt) / 1_000_000,
            ),
            remoteAddress,
            outcome,
          }),
        );
      } catch (error) {
        console.error(
          `consoleRequest log failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };
    const responseWrite = response.write.bind(response);
    function responseWriteWithByteCount(
      callback?: (error: Error | null | undefined) => void,
    ): boolean;
    function responseWriteWithByteCount(
      chunk: Uint8Array | string,
      callback?: (error: Error | null | undefined) => void,
    ): boolean;
    function responseWriteWithByteCount(
      chunk: Uint8Array | string,
      encoding: BufferEncoding,
      callback?: (error: Error | null | undefined) => void,
    ): boolean;
    function responseWriteWithByteCount(
      chunkOrCallback?:
        Uint8Array | string | ((error: Error | null | undefined) => void),
      encodingOrCallback?:
        BufferEncoding | ((error: Error | null | undefined) => void),
      callback?: (error: Error | null | undefined) => void,
    ): boolean {
      const chunk =
        typeof chunkOrCallback === 'function' ? undefined : chunkOrCallback;
      const result =
        chunkOrCallback === undefined
          ? responseWrite('')
          : typeof chunkOrCallback === 'function'
            ? responseWrite(chunkOrCallback)
            : typeof encodingOrCallback === 'string'
              ? responseWrite(chunkOrCallback, encodingOrCallback, callback)
              : responseWrite(chunkOrCallback, encodingOrCallback);
      bytesSent += byteLengthOfResponseChunk(
        chunk,
        typeof encodingOrCallback === 'string' ? encodingOrCallback : undefined,
      );
      return result;
    }
    response.write = responseWriteWithByteCount;
    const responseEnd = response.end.bind(response);
    function responseEndWithByteCount(
      callback?: () => void,
    ): http.ServerResponse;
    function responseEndWithByteCount(
      chunk: Uint8Array | string,
      callback?: () => void,
    ): http.ServerResponse;
    function responseEndWithByteCount(
      chunk: Uint8Array | string,
      encoding: BufferEncoding,
      callback?: () => void,
    ): http.ServerResponse;
    function responseEndWithByteCount(
      chunkOrCallback?: Uint8Array | string | (() => void),
      encodingOrCallback?: BufferEncoding | (() => void),
      callback?: () => void,
    ): http.ServerResponse {
      const chunk =
        typeof chunkOrCallback === 'function' ? undefined : chunkOrCallback;
      const result =
        typeof chunkOrCallback === 'function'
          ? responseEnd(chunkOrCallback)
          : chunkOrCallback === undefined
            ? responseEnd(callback)
            : typeof encodingOrCallback === 'string'
              ? responseEnd(chunkOrCallback, encodingOrCallback, callback)
              : responseEnd(chunkOrCallback, encodingOrCallback);
      bytesSent += byteLengthOfResponseChunk(
        chunk,
        typeof encodingOrCallback === 'string' ? encodingOrCallback : undefined,
      );
      return result;
    }
    response.end = responseEndWithByteCount;
    response.once('finish', () => logRequest('completed'));
    response.once('close', () => {
      if (!response.writableFinished) logRequest('aborted');
    });
    listener(request, response);
  };

const projectCacheStates = new WeakMap<
  WebServerOptions,
  {
    resolver: (pjcode: string) => Pick<ProjectIssuesCacheRepository, 'read'>;
    repositories: Map<string, ProjectIssuesCacheRepository>;
  }
>();

const projectCachesFor = (options: WebServerOptions) => {
  const existing = projectCacheStates.get(options);
  if (existing !== undefined) return existing;
  const repositories = new Map<string, ProjectIssuesCacheRepository>();
  const build = (pjcode: string): ProjectIssuesCacheRepository => {
    const cachePath = projectCacheDirectory(pjcode);
    const runFold = options.projectCacheFoldRunner;
    const repository = new ProjectIssuesCacheRepository(
      new LocalStorageCacheRepository(new LocalStorageRepository(), cachePath),
      {
        recoverPendingOnRead: true,
        ...(runFold === undefined
          ? {}
          : { runFold: (key: string) => runFold({ cachePath, key }) }),
      },
    );
    repositories.set(pjcode, repository);
    return repository;
  };
  const defaultProjectIssuesCacheRepository = build(
    options.dashboardProjectNames[0] ?? 'default',
  );
  const projectIssuesCacheRepository =
    options.projectIssuesCacheRepository ?? defaultProjectIssuesCacheRepository;
  const defaultProjectIssuesCacheRepositoryResolver =
    createProjectIssuesCacheRepositoryResolver(
      options.dashboardProjectNames[0] ?? 'default',
      defaultProjectIssuesCacheRepository,
      build,
    );
  const projectIssuesCacheRepositoryResolver =
    options.projectIssuesCacheRepositoryResolver ??
    (options.projectIssuesCacheRepository === undefined
      ? (pjcode) => defaultProjectIssuesCacheRepositoryResolver(pjcode)
      : () => projectIssuesCacheRepository);
  const state = {
    resolver: projectIssuesCacheRepositoryResolver,
    repositories,
  };
  projectCacheStates.set(options, state);
  return state;
};

const consoleV2CookieTokens = (cookieHeader: string | undefined): string[] => {
  if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) {
    return [];
  }
  const tokens: string[] = [];
  for (const segment of cookieHeader.split(';')) {
    const separatorIndex = segment.indexOf('=');
    if (separatorIndex === -1) {
      continue;
    }
    if (segment.slice(0, separatorIndex).trim() === CONSOLE_TOKEN_COOKIE) {
      tokens.push(segment.slice(separatorIndex + 1).trim());
    }
  }
  return tokens;
};

export type ConsoleV2RequestForAuthorization = {
  url: URL;
  headers: Readonly<Record<string, string | undefined>>;
};

export type ConsoleV2AuthorizationOptions = Pick<
  WebServerOptions,
  | 'accessToken'
  | 'previousAccessToken'
  | 'previousAccessTokens'
  | 'revokedConsoleAccessTokenSha256'
  | 'consoleAccessTokenReplacementRecord'
  | 'consoleAccessTokenReplacementStore'
>;

export const authorizeConsoleV2Request = (
  options: ConsoleV2AuthorizationOptions,
  secure: boolean,
  request: ConsoleV2RequestForAuthorization,
): boolean => {
  const authorization = authorizeConsoleRequest({
    accessToken: options.accessToken,
    previousAccessToken: options.previousAccessToken ?? null,
    previousAccessTokens: options.previousAccessTokens,
    consoleAccessTokenReplacementRecord:
      currentConsoleAccessTokenReplacementRecord(options),
    onPreviousAccepted: (tokenSha256) =>
      options.consoleAccessTokenReplacementStore?.recordAcceptance(tokenSha256),
    revokedConsoleAccessTokenSha256: options.revokedConsoleAccessTokenSha256,
    secure,
    now: new Date(),
    queryToken: request.url.searchParams
      .getAll('k')
      .filter((token) => token !== ''),
    headerToken: request.headers[CONSOLE_TOKEN_HEADER],
    cookieToken: consoleV2CookieTokens(request.headers.cookie),
  });
  if (authorization.outcome === 'rejected') {
    return false;
  }
  if (authorization.outcome === 'previous' && !authorization.handoff) {
    console.info(
      formatRecordAcceptedConsoleAccessTokenLog({
        pathname: redactConsoleRequestLogPathname(request.url.pathname),
        via: authorization.via,
        userAgent: request.headers['user-agent'],
      }),
    );
  }
  return true;
};

export const createConsoleV2AccessTokenAuthorizer = (
  options: ConsoleV2AuthorizationOptions,
  secure: boolean,
): ((request: ConsoleV2RequestForAuthorization) => boolean) => {
  const decisions = new WeakMap<ConsoleV2RequestForAuthorization, boolean>();
  return (request) => {
    const known = decisions.get(request);
    if (known !== undefined) {
      return known;
    }
    const decision = authorizeConsoleV2Request(options, secure, request);
    decisions.set(request, decision);
    return decision;
  };
};

const createRequestHandler = (
  options: WebServerOptions,
  secure: boolean,
  redirectQueryToken = true,
) => {
  const dashboardComposeRunner =
    dashboardComposeRunners.get(options) ?? runDashboardComposeInWorker;
  const projectIssuesCacheRepositoryResolver =
    projectCachesFor(options).resolver;
  const projectIssuesCacheRepository =
    options.projectIssuesCacheRepository ??
    projectIssuesCacheRepositoryResolver(
      options.dashboardProjectNames[0] ?? 'default',
    );
  const handleV1: ConsoleHttpRequestListener = (request, response) => {
    applyConsoleSecurityHeaders(response, options.uiDistDir);
    if (secure) {
      response.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    handleWebRequest(
      options,
      request,
      response,
      secure,
      redirectQueryToken,
      dashboardComposeRunner,
    ).catch((error: unknown) => {
      if (isClientDisconnect(error, request)) {
        logClientDisconnect(error, request.url);
        return;
      }
      console.error('console request failed', error);
      if (options.consoleErrorReporter != null) {
        void options.consoleErrorReporter(error, request.url ?? '/');
      }
      sendInternalServerError(response);
    });
  };
  const attachmentOutbox = options.attachmentOutbox;
  const requestHandler = createConsoleHttpRequestListener({
    handleV1,
    v2: {
      accessToken: options.accessToken,
      readLocalAttachment:
        attachmentOutbox === undefined
          ? undefined
          : (id: string) => attachmentOutbox.readAttachment(id),
      revokedAccessTokenSha256s: options.revokedConsoleAccessTokenSha256 ?? [],
      authorizeAccessToken: createConsoleV2AccessTokenAuthorizer(
        options,
        secure,
      ),
      changeLogBaseDirectory:
        options.consoleDataOutputDir === null
          ? null
          : path.join(options.consoleDataOutputDir, 'console-v2'),
      uiDistDir:
        options.v2UiDistDir ??
        path.join(path.dirname(options.uiDistDir), 'v2-ui-dist'),
      logError: (error) => console.error('console v2 request failed', error),
      projectIssuesCacheRepository,
      projectIssuesCacheRepositoryResolver,
      resolveProjectId:
        options.resolveProject === null || options.resolveProject === undefined
          ? undefined
          : async (projectCode) => {
              const binding = await options.resolveProject?.(projectCode);
              return binding?.project.id ?? null;
            },
      resolveProject:
        options.resolveProject === null || options.resolveProject === undefined
          ? undefined
          : async (projectCode) => {
              const binding = await options.resolveProject?.(projectCode);
              return binding?.project ?? null;
            },
      listProjectCodes: () => Promise.resolve(options.dashboardProjectNames),
      consoleProjectConfigDirectory:
        options.dashboardProjectConfigDirectory ?? null,
      resolveGithubToken: options.resolveGithubToken ?? null,
      resolveProjectRepository:
        options.resolveUnqueuedProjectRepository ?? null,
      resolveUnqueuedProjectRepository:
        options.resolveUnqueuedProjectRepository ?? null,
      resolveContentRepository: options.resolveIssueRepository ?? undefined,
      resolveUnqueuedContentRepository:
        options.resolveUnqueuedIssueRepository ?? undefined,
      issueRepository: options.issueRepository ?? undefined,
      attachmentRepository:
        options.enableConsoleV2IssueOperations === true
          ? (options.issueAttachmentRepository ?? undefined)
          : undefined,
      isRepositoryConfigured:
        options.enableConsoleV2IssueOperations === true
          ? (options.isRepositoryConfigured ?? undefined)
          : undefined,
      writeLogLine: (line) => console.log(line),
      now: () => new Date(),
    },
  });
  return createConsoleRequestLogHandler(requestHandler);
};

type ConsoleWebServer = http.Server & {
  consoleSyncService: ConsoleSyncService;
};

export const createWebServer = (
  options: WebServerOptions,
): ConsoleWebServer => {
  dashboardComposeRunners.set(
    options,
    createCoalescedRunner(runDashboardComposeInWorker),
  );
  const syncStateParent =
    options.consoleActionStoreDir ?? options.consoleDataOutputDir;
  const consoleSyncService = (options.consoleSyncService ??=
    createConsoleSyncService(
      Date.now(),
      syncStateParent === null
        ? null
        : path.join(syncStateParent, 'console-sync-state'),
    ));
  options.imageByteCache ??= createImageByteCache({
    maxTotalBytes: 64 * 1024 * 1024,
    maxEntryBytes: 20 * 1024 * 1024,
    immutableTtlMs: 7 * 24 * 60 * 60 * 1000,
    mutableTtlMs: 5 * 60 * 1000,
  });
  resolveDuplicateSweeper(options);
  const drainState: DrainState = { draining: false, operations: new Set() };
  drainStates.set(options, drainState);
  const server: ConsoleWebServer = Object.assign(
    http.createServer(createRequestHandler(options, false)),
    { consoleSyncService },
  );
  server.on('upgrade', createOperationUpgradeHandler(options, false, server));
  serverDrainStates.set(server, drainState);
  if (syncStateParent !== null) {
    const context = operationContextOf(options);
    const pressed = createPressedOperationRuntime(
      syncStateParent,
      (requestPath, body) =>
        dispatchPressedOperationReplay(options, requestPath, body),
      context === null
        ? undefined
        : (actionId) => readStoredActionRecordFor(context, actionId),
      pressedOperationComparisonOf(options),
    );
    pressedOperationsByServerOptions.set(options, pressed);
    if (options.issueRepository != null) {
      const pressedOperationTimer = setInterval(() => {
        void pressed.resend().catch((error: unknown) => {
          console.error(
            '[console-pressed-operation-queue] resend failed:',
            error,
          );
        });
      }, options.pressedOperationResendIntervalMs ?? 30_000);
      pressedOperationTimer.unref();
      server.once('close', () => clearInterval(pressedOperationTimer));
    }
  }
  webServerResources.set(server, {
    httpsServer: null,
    pendingHttpsServers: new Set(),
    stopped: false,
    renewalTimer: null,
    stopConsoleTimeTrackingSelectionSync: null,
    stopConsoleStatusLabelSync: null,
    stopConsoleListItemUpdateSync: null,
    stopConsoleStatusWatch: null,
    flushProjectCacheFolds: async () => {
      const results = await Promise.allSettled(
        [...projectCachesFor(options).repositories.values()].map((repository) =>
          repository.flushPendingFolds(),
        ),
      );
      const failed = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );
      if (failed !== undefined) throw failed.reason;
    },
    consoleSyncService: options.consoleSyncService,
    consoleWebPushTimer: null,
  });
  return server;
};

export type StartWebServerOptions = WebServerOptions & {
  port: number;
  warmIssueCachesAtStart?: boolean;
};

type WebServerResources = {
  flushProjectCacheFolds: () => Promise<void>;
  httpsServer: http2.Http2SecureServer | null;
  pendingHttpsServers: Set<http2.Http2SecureServer>;
  stopped: boolean;
  renewalTimer: NodeJS.Timeout | null;
  stopConsoleTimeTrackingSelectionSync: (() => void) | null;
  stopConsoleStatusLabelSync: (() => void) | null;
  stopConsoleListItemUpdateSync: (() => void) | null;
  stopConsoleStatusWatch: (() => void) | null;
  consoleSyncService: ConsoleSyncService;
  consoleWebPushTimer: NodeJS.Timeout | null;
};
const webServerResources = new WeakMap<http.Server, WebServerResources>();

const secureServerSockets = new WeakMap<
  http2.Http2SecureServer,
  Set<net.Socket>
>();

const createOperationUpgradeHandler = (
  options: WebServerOptions,
  secure: boolean,
  server: http.Server | http2.Http2SecureServer,
): ((
  request: http.IncomingMessage,
  socket: net.Socket,
  head: Buffer,
) => void) => {
  const operationSockets = new WebSocketServer({
    noServer: true,
    maxPayload: options.requestBodyMaxBytes ?? 10 * 1024 * 1024,
  });
  return (
    request: http.IncomingMessage,
    socket: net.Socket,
    head: Buffer,
  ): void => {
    const rejectUpgrade = (status: number): void => {
      socket.end(
        `HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Not Found'}\r\nConnection: close\r\n\r\n`,
      );
    };
    if (
      request.url !== '/api/operations/ws' ||
      request.headers.upgrade?.toLowerCase() !== 'websocket'
    ) {
      const response = new http.ServerResponse(request);
      response.shouldKeepAlive = false;
      response.once('finish', () => socket.end());
      response.assignSocket(socket);
      server.emit('request', request, response);
      return;
    }
    if (request.headers.origin !== undefined) {
      try {
        if (
          new URL(request.headers.origin).origin !==
          `${secure ? 'https' : 'http'}://${request.headers.host}`
        ) {
          rejectUpgrade(403);
          return;
        }
      } catch {
        rejectUpgrade(403);
        return;
      }
    }
    const authorization = authorizeConsoleRequest({
      accessToken: options.accessToken,
      previousAccessToken: options.previousAccessToken ?? null,
      previousAccessTokens: options.previousAccessTokens,
      secure,
      now: new Date(),
      queryToken: null,
      headerToken: request.headers[CONSOLE_TOKEN_HEADER],
      cookieToken: extractCookieToken(request.headers.cookie, secure),
    });
    if (authorization.outcome === 'rejected') {
      rejectUpgrade(401);
      return;
    }
    operationSockets.handleUpgrade(request, socket, head, (ws) => {
      ws.on('error', () => undefined);
      ws.once('message', (data, isBinary) => {
        void (async () => {
          const envelope = isBinary ? null : parseRequestBody(data.toString());
          const apiPath = envelope?.apiPath;
          const body = envelope?.body;
          if (
            typeof apiPath !== 'string' ||
            (!pressedOperationPaths.has(apiPath) &&
              ![
                '/api/actionstatus',
                '/api/timer',
                '/api/createworkflowissue',
                '/api/createtaskstatus',
                CONSOLE_TIMER_SETTINGS_REQUEST_PATH,
              ].includes(apiPath)) ||
            !isRecord(body)
          ) {
            ws.send(
              JSON.stringify({
                statusCode: 400,
                payload: { error: 'invalid request' },
              }),
            );
            ws.close();
            return;
          }
          const parsedBody = body;
          if (
            typeof envelope?.predecessorActionId === 'string' &&
            envelope.predecessorActionId.length > 0
          )
            parsedBody.predecessorActionId = envelope.predecessorActionId;
          const startedAt = new Date();
          const response = Object.assign(new EventEmitter(), {
            writableFinished: false,
            writableEnded: false,
            statusCode: 0,
          });
          const onClose = (): void => {
            response.emit('close');
          };
          socket.once('close', onClose);
          const actionId = actionIdOfRequestBody(parsedBody);
          const receipt =
            actionId === null
              ? null
              : startConsoleActionReceipt({
                  actionId,
                  route: apiPath,
                  response,
                  write: (line) => console.log(line),
                  now: () => new Date(),
                });
          try {
            const result = await handleOperationApi(
              options,
              apiPath,
              parsedBody,
              receipt,
              pressedOperationsByServerOptions.get(options),
            );
            console.info(
              formatConsoleRequestLogLine({
                startedAt,
                method: 'POST',
                pathname: apiPath,
                statusCode: result?.statusCode ?? 404,
                bytesSent: 0,
                durationMs: Date.now() - startedAt.getTime(),
                remoteAddress: request.socket.remoteAddress,
                outcome: 'completed',
              }),
            );
            if (ws.readyState === ws.OPEN) {
              ws.send(
                JSON.stringify(
                  result === null
                    ? { statusCode: 404, payload: { error: 'Not Found' } }
                    : { statusCode: result.statusCode, payload: result.body },
                ),
              );
              response.statusCode = result?.statusCode ?? 404;
              response.writableEnded = true;
              response.writableFinished = true;
              ws.close();
            }
          } finally {
            socket.removeListener('close', onClose);
            receipt?.finish();
          }
        })().catch(() => {
          ws.close(1011);
        });
      });
    });
  };
};

const createSecureConsoleServer = (
  credentials: Pick<https.ServerOptions, 'key' | 'cert'>,
  options: WebServerOptions,
): http2.Http2SecureServer => {
  const server = http2.createSecureServer({
    ...credentialsWithHttpsTlsOptions(credentials),
    allowHTTP1: true,
  });
  const handler = createRequestHandler(options, true);
  const invokeHttp2CompatibilityHandler = (
    request: http2.Http2ServerRequest,
    response: http2.Http2ServerResponse,
  ): void => {
    Reflect.apply(handler, undefined, [request, response]);
  };
  server.on('request', invokeHttp2CompatibilityHandler);
  server.on('upgrade', createOperationUpgradeHandler(options, true, server));
  const sockets = new Set<net.Socket>();
  secureServerSockets.set(server, sockets);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  return server;
};

const listenHttpsServer = (
  server: http2.Http2SecureServer,
  port: number,
  host?: string,
): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

const readCertificateCredentials = (paths: {
  certificatePath: string;
  keyPath: string;
}): { key: Buffer; cert: Buffer } => ({
  key: fs.readFileSync(paths.keyPath),
  cert: fs.readFileSync(paths.certificatePath),
});

const readUsableCertificateCredentials = (paths: {
  certificatePath: string;
  keyPath: string;
}): Pick<https.ServerOptions, 'key' | 'cert'> | null => {
  try {
    const credentials = readCertificateCredentials(paths);
    const certificate = new X509Certificate(credentials.cert);
    if (Date.parse(certificate.validTo) <= Date.now()) {
      console.error('HTTPS certificate is expired');
      return null;
    }
    const key = createPrivateKey(credentials.key);
    const certificatePublicKey = certificate.publicKey.export({
      format: 'der',
      type: 'spki',
    });
    const keyPublicKey = createPublicKey(key).export({
      format: 'der',
      type: 'spki',
    });
    if (!certificatePublicKey.equals(keyPublicKey)) {
      console.error('HTTPS certificate and key do not match');
      return null;
    }
    return { key: credentials.key, cert: credentials.cert };
  } catch (error) {
    console.error(
      'Failed to read usable HTTPS certificate credentials:',
      error,
    );
    return null;
  }
};

const certificateFilesExist = (paths: {
  certificatePath: string;
  keyPath: string;
}): boolean =>
  fs.existsSync(paths.certificatePath) && fs.existsSync(paths.keyPath);

const createListeningHttpsServer = async (
  options: StartWebServerOptions,
  credentials: Pick<https.ServerOptions, 'key' | 'cert'>,
  listenHost: string | undefined,
  registerServer: (server: http2.Http2SecureServer) => void,
  unregisterServer: (server: http2.Http2SecureServer) => void,
  isStopped: () => boolean,
): Promise<http2.Http2SecureServer | null> => {
  if (options.httpsPort === undefined || isStopped()) return null;
  const server = createSecureConsoleServer(credentials, options);
  registerServer(server);
  try {
    await listenHttpsServer(server, options.httpsPort, listenHost);
    if (isStopped()) {
      server.close();
      return null;
    }
    return server;
  } catch (error) {
    unregisterServer(server);
    server.close();
    throw error;
  }
};

const handBackAcmeDataDirectory = async (
  options: StartWebServerOptions,
  acmeDataDirectory: string,
): Promise<void> => {
  const hostUserId = process.getuid?.() ?? 0;
  const hostGroupId = process.getgid?.() ?? 0;
  const handBackFailureMessagePrefix = `failed to hand ${acmeDataDirectory} back to uid ${hostUserId}:${hostGroupId}`;
  try {
    const result = await (options.runLegoCommand ?? runDockerLegoCommand)(
      buildLegoChownDockerArgs({
        acmeDataDirectory,
        hostUserId,
        hostGroupId,
      }),
    );
    if (result.exitCode !== 0) {
      console.error(`${handBackFailureMessagePrefix}: ${result.output}`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`${handBackFailureMessagePrefix}: ${reason}`);
  }
};

const certificateAcquisition = async (
  options: StartWebServerOptions,
  httpsServer: http2.Http2SecureServer | null,
  listenHost?: string,
  isStopped: () => boolean = () => false,
  registerPendingServer: (server: http2.Http2SecureServer) => void = () =>
    undefined,
  unregisterPendingServer: (server: http2.Http2SecureServer) => void = () =>
    undefined,
): Promise<http2.Http2SecureServer | null> => {
  const acmeIpAddress = options.acmeIpAddress;
  if (
    !shouldScheduleCertificateRenewal(options) ||
    options.acmeDataDirectory === undefined ||
    acmeIpAddress === undefined
  ) {
    return httpsServer;
  }
  if (isStopped()) return httpsServer;
  const paths = certificateFilePaths(options.acmeDataDirectory, acmeIpAddress);
  try {
    fs.mkdirSync(options.acmeDataDirectory, { recursive: true, mode: 0o700 });
  } catch (error) {
    console.error(error);
    return httpsServer;
  }
  const mode = selectCertificateAcquisitionMode(certificateFilesExist(paths));
  const command = buildLegoDockerArgs({
    mode,
    acmeDataDirectory: options.acmeDataDirectory,
    acmeServerUrl: options.acmeServerUrl ?? LETS_ENCRYPT_STAGING_DIRECTORY_URL,
    acmeIpAddress,
    hostUserId: process.getuid?.() ?? 0,
    hostGroupId: process.getgid?.() ?? 0,
  });
  try {
    let result: LegoCommandResult;
    const runLegoCommand = options.runLegoCommand ?? runDockerLegoCommand;
    const commandPromise = runLegoCommand(command);
    try {
      result = await commandPromise;
    } finally {
      await handBackAcmeDataDirectory(options, options.acmeDataDirectory);
    }
    if (result.exitCode !== 0) {
      console.error(result.output);
      if (httpsServer === null && certificateFilesExist(paths)) {
        try {
          return await createListeningHttpsServer(
            options,
            readCertificateCredentials(paths),
            listenHost,
            registerPendingServer,
            unregisterPendingServer,
            isStopped,
          );
        } catch (error) {
          console.error(error);
        }
      }
      return httpsServer;
    }
    const credentials = readUsableCertificateCredentials(paths);
    if (credentials === null) return httpsServer;
    if (isStopped()) return httpsServer;
    if (httpsServer !== null) {
      httpsServer.setSecureContext(credentialsWithHttpsTlsOptions(credentials));
      return httpsServer;
    }
    return await createListeningHttpsServer(
      options,
      credentials,
      listenHost,
      registerPendingServer,
      unregisterPendingServer,
      isStopped,
    );
  } catch (error) {
    console.error(error);
    return httpsServer;
  }
};

const MERMAID_FRAME_REQUEST_PATHS_TO_WARM = [
  '/mermaid-frame.html',
  '/assets/mermaid-frame.js',
] as const;

const logStaticAssetWarmUpFailure = (error: unknown): void => {
  const message = error instanceof Error ? error.message : String(error);
  console.error('Static asset compression warm-up failed:', message);
};

const warmMermaidFrameCompression = (uiDistDir: string): void => {
  for (const requestPath of MERMAID_FRAME_REQUEST_PATHS_TO_WARM) {
    const filePath = resolveStaticFilePath(uiDistDir, requestPath);
    if (filePath === null || !isCompressibleStaticAssetPath(filePath)) {
      continue;
    }
    const content = readStaticFile(filePath);
    if (content === null) {
      continue;
    }
    prepareStaticAssetCompression({ filePath, content }).catch(
      logStaticAssetWarmUpFailure,
    );
  }
};

export const logConsoleWarmUpFailure = (error: unknown): void => {
  const message = error instanceof Error ? error.message : String(error);
  console.error('Console issue cache warm-up failed:', message);
};

const CONSOLE_STATUS_LABEL_SYNC_INTERVAL_MS = 120_000;
const CONSOLE_LIST_ITEM_UPDATE_SYNC_INTERVAL_MS = 10_000;

const safeStatusLabelSyncMessage = (value: unknown): string => {
  const raw = value instanceof Error ? value.message : String(value);
  const envTokens = [process.env.GH_TOKEN, process.env.GITHUB_TOKEN].filter(
    (token): token is string => typeof token === 'string' && token.length > 0,
  );
  const withoutEnvTokens = envTokens.reduce(
    (message, token) => message.replaceAll(token, '[redacted]'),
    raw,
  );
  return withoutEnvTokens.replace(
    /gh[pousr]_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+/g,
    '[redacted]',
  );
};

const startConsoleStatusLabelSyncForWebServer = (
  options: WebServerOptions,
): (() => void) => {
  const context = operationContextOf(options);
  if (context === null) {
    return () => undefined;
  }
  const writeConsoleListsFromRead =
    options.writesConsoleListsFromStatusSync !== false &&
    options.consoleDataOutputDir !== null &&
    options.dashboardProjectConfigDirectory !== undefined
      ? createConsoleListsSyncWriter({
          consoleDataOutputDir: options.consoleDataOutputDir,
          projectConfigDirectory: options.dashboardProjectConfigDirectory,
        })
      : undefined;
  return startConsoleStatusLabelSyncForProjects({
    intervalMs: CONSOLE_STATUS_LABEL_SYNC_INTERVAL_MS,
    listPjcodes: () =>
      options.dashboardProjectNames.filter(
        (pjcode) => options.isPjcodeConfigured?.(pjcode) ?? true,
      ),
    context:
      writeConsoleListsFromRead === undefined
        ? context
        : { ...context, writeConsoleListsFromRead },
    onError: (target, error) => {
      const targetLabel = target === '' ? '' : ` for project ${target}`;
      console.error(
        `Console status label sync failed${targetLabel}: ${safeStatusLabelSyncMessage(error)}`,
      );
    },
  });
};

const startConsoleListItemUpdateSyncForWebServer = (
  options: WebServerOptions,
): (() => void) => {
  if (options.consoleDataOutputDir === null) return () => undefined;
  const context = operationContextOf(options);
  const resolveIssueRepository =
    context?.resolveIssueRepository ?? options.resolveIssueRepository;
  if (resolveIssueRepository === null || resolveIssueRepository === undefined) {
    return () => undefined;
  }
  const consoleDataOutputDir = options.consoleDataOutputDir;
  const host = createConsoleListItemUpdateSyncWorkerHost({
    consoleDataOutputDir,
    workerFilePath: resolveConsoleListItemUpdateSyncWorkerPath(__filename),
    runInProcess: shouldRunFoldInProcess(__filename),
  });
  const inFlight = new Set<Promise<void>>();
  const useCase = new ConsoleListItemIssueUpdateSyncUseCase(
    (repositoryNameWithOwner) =>
      resolveIssueRepository(
        `https://github.com/${repositoryNameWithOwner}/issues/0`,
      ),
    () =>
      options.dashboardProjectNames
        .filter((pjcode) => options.isPjcodeConfigured?.(pjcode) ?? true)
        .map((pjcode) => host.repositoryForPjcode(pjcode)),
  );
  const stop = startConsoleStatusLabelSyncBatch({
    intervalMs: CONSOLE_LIST_ITEM_UPDATE_SYNC_INTERVAL_MS,
    listTargets: async () => useCase.listRepositoryNamesWithOwner(),
    runForTargets: (targets, settle) => {
      const running = useCase.syncRepositories([...targets], settle);
      inFlight.add(running);
      void running.then(
        () => inFlight.delete(running),
        () => inFlight.delete(running),
      );
      return running;
    },
    onError: (target, error) => {
      console.error(
        `Console issue update sync failed${target === '' ? '' : ` for repository ${target}`}: ${safeStatusLabelSyncMessage(error)}`,
      );
    },
  });
  return () => {
    stop();
    void Promise.allSettled([...inFlight])
      .then(() => host.terminate())
      .catch((error) =>
        console.error('Console issue update sync failed:', error),
      );
  };
};

export const startWebServer = async (
  startOptions: StartWebServerOptions,
): Promise<http.Server> => {
  let stopConsoleStatusWatch: (() => void) | null = null;
  let statusChangeProcessor = startOptions.statusChangeProcessor;
  const recentListRequests = new Map<string, number>();
  const projectCaches = projectCachesFor(startOptions);
  for (const pjcode of startOptions.dashboardProjectNames) {
    if (!(startOptions.isPjcodeConfigured?.(pjcode) ?? true)) continue;
    const repository = projectCaches.resolver(pjcode);
    if (!(repository instanceof ProjectIssuesCacheRepository)) continue;
    const projectIds = new Set<string>();
    if (projectCaches.repositories.has(pjcode)) {
      const storage = new LocalStorageRepository();
      for (const name of storage.listFiles(projectCacheDirectory(pjcode)))
        if (name.startsWith('allIssues-') && name.endsWith('.pending'))
          projectIds.add(name.slice('allIssues-'.length, -'.pending'.length));
    }
    for (const projectId of projectIds)
      await repository.flushPendingFolds(projectId).catch((error: unknown) => {
        console.error(
          `Failed to recover project cache for board ${pjcode}`,
          error,
        );
      });
  }
  if (startOptions.consoleDataOutputDir !== null) {
    const statusChangeCacheResolver = projectCaches.resolver;
    const wiring = createConsoleStatusChangeWiring({
      ...startOptions,
      consoleDataOutputDir: startOptions.consoleDataOutputDir,
      projectIssuesCacheRepositoryResolver: statusChangeCacheResolver,
      hasOpenListStream: (pjcode) =>
        (startOptions.hasOpenListStream ?? hasOpenListStream)(pjcode) ||
        Date.now() - (recentListRequests.get(pjcode) ?? -Infinity) < 60_000,
    });
    if (statusChangeProcessor === undefined)
      statusChangeProcessor = wiring.processor;
    stopConsoleStatusWatch = wiring.startWatch();
  }
  const options: StartWebServerOptions = Object.assign(startOptions, {
    statusChangeProcessor,
    recordConsoleListRequest: (pjcode: string) =>
      recentListRequests.set(pjcode, Date.now()),
  });
  const listenHost =
    options.listenHost ??
    (process.env.TDPM_CONSOLE_LISTEN_HOST?.trim() || undefined);
  const outboxDirectoryParent =
    options.consoleActionStoreDir ?? options.consoleDataOutputDir;
  if (
    options.attachmentOutbox === undefined &&
    outboxDirectoryParent !== null &&
    options.issueAttachmentRepository !== null &&
    options.issueAttachmentRepository !== undefined
  ) {
    options.attachmentOutbox = new ConsoleAttachmentOutbox({
      directory: path.join(outboxDirectoryParent, 'attachment-outbox'),
    });
  }
  const server = createWebServer(options);
  const retryContext = operationContextOf(options);
  if (
    retryContext?.attachmentOutbox !== undefined &&
    retryContext.issueAttachmentRepository !== null
  ) {
    const attachmentOutboxDependencies = {
      uploadAttachment:
        retryContext.issueAttachmentRepository.uploadAttachment.bind(
          retryContext.issueAttachmentRepository,
        ),
      executeWrite: async (
        requestPath: string,
        body: Record<string, unknown>,
      ) => {
        const result = await handleOperationApi(options, requestPath, body);
        return (
          result ?? {
            statusCode: 502,
            body: { ok: false, error: 'console operation unavailable' },
          }
        );
      },
    };
    void retryContext.attachmentOutbox
      .processDue(attachmentOutboxDependencies)
      .catch((error) =>
        console.error(
          '[console-attachment-outbox] initial pass failed:',
          error,
        ),
      );
    startConsoleAttachmentOutboxRetries(
      retryContext.attachmentOutbox,
      attachmentOutboxDependencies,
    );
  }
  if (retryContext !== null) {
    try {
      resumeConsoleElapsedCommentRetries(retryContext);
    } catch (error) {
      console.error('Failed to resume elapsed comment retries:', error);
    }
  }
  await pressedOperationsByServerOptions.get(options)?.resend();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    const onListening = (): void => {
      server.removeListener('error', reject);
      resolve();
    };
    if (listenHost === undefined) {
      server.listen(options.port, onListening);
    } else {
      server.listen(options.port, listenHost, onListening);
    }
  });
  warmMermaidFrameCompression(options.uiDistDir);
  if (options.warmIssueCachesAtStart === true) {
    const warmContext = operationContextOf(options);
    if (warmContext !== null) {
      warmConsoleIssueCaches(options.dashboardProjectNames, {
        resolveProject: warmContext.resolveProject,
        resolveIssueRepository: warmContext.resolveIssueRepository,
      }).catch(logConsoleWarmUpFailure);
    }
  }
  const stopConsoleTimeTrackingSelectionSync =
    startConsoleTimeTrackingSelectionSync({
      config: options.consoleTimeTrackingSelection,
      consoleDataOutputDir: options.consoleDataOutputDir,
      configuredPjcodes: () =>
        options.dashboardProjectNames.filter(
          (pjcode) => options.isPjcodeConfigured?.(pjcode) ?? true,
        ),
    });
  const stopConsoleStatusLabelSync =
    startConsoleStatusLabelSyncForWebServer(options);
  const stopConsoleListItemUpdateSync =
    startConsoleListItemUpdateSyncForWebServer(options);
  let httpsServer: http2.Http2SecureServer | null = null;
  const resources = webServerResources.get(server);
  const isStopped = (): boolean =>
    webServerResources.get(server)?.stopped === true;
  const registerPendingServer = (pendingServer: http2.Http2SecureServer) => {
    webServerResources.get(server)?.pendingHttpsServers.add(pendingServer);
  };
  const runCertificateAcquisition = (): Promise<void> => {
    return certificateAcquisition(
      options,
      httpsServer,
      listenHost,
      isStopped,
      registerPendingServer,
      (pendingServer) =>
        webServerResources
          .get(server)
          ?.pendingHttpsServers.delete(pendingServer),
    ).then((updatedServer) => {
      if (updatedServer === null) return;
      const currentResources = webServerResources.get(server);
      currentResources?.pendingHttpsServers.delete(updatedServer);
      if (isStopped()) {
        updatedServer.close();
        return;
      }
      httpsServer = updatedServer;
      if (currentResources !== undefined)
        currentResources.httpsServer = updatedServer;
    });
  };
  if (shouldScheduleCertificateRenewal(options)) {
    const acmeDataDirectory = options.acmeDataDirectory;
    const acmeIpAddress = options.acmeIpAddress;
    if (acmeDataDirectory !== undefined && acmeIpAddress !== undefined) {
      const paths = certificateFilePaths(acmeDataDirectory, acmeIpAddress);
      const currentCredentials = readUsableCertificateCredentials(paths);
      if (currentCredentials === null) {
        await runCertificateAcquisition();
      } else {
        try {
          httpsServer = await createListeningHttpsServer(
            options,
            currentCredentials,
            listenHost,
            registerPendingServer,
            (pendingServer) =>
              resources?.pendingHttpsServers.delete(pendingServer),
            isStopped,
          );
          if (httpsServer !== null)
            resources?.pendingHttpsServers.delete(httpsServer);
          if (resources !== undefined) resources.httpsServer = httpsServer;
        } catch (error) {
          console.error(error);
        }
        void runCertificateAcquisition();
      }
    }
  }
  const renewalTimer = shouldScheduleCertificateRenewal(options)
    ? setInterval(() => {
        void runCertificateAcquisition().catch((error) => console.error(error));
      }, CERTIFICATE_RENEWAL_INTERVAL_MS)
    : null;
  const consoleWebPushTimer =
    options.consoleWebPush == null || options.consoleDataOutputDir === null
      ? null
      : startConsoleWebPushPolling({
          options: options.consoleWebPush,
          store: getConsoleWebPushSubscriptionStore({
            optionsKey: options,
            dataDirectory: options.consoleDataOutputDir,
            actionStoreDirectory: options.consoleActionStoreDir,
          }),
          dataDirectory: options.consoleDataOutputDir,
          projectCodes: options.dashboardProjectNames,
          readLists: server.consoleSyncService.readLists.bind(
            server.consoleSyncService,
          ),
          now: Date.now,
          onError: (error) =>
            console.error('Console web push notification failed:', error),
        });
  renewalTimer?.unref();
  webServerResources.set(server, {
    httpsServer,
    pendingHttpsServers: resources?.pendingHttpsServers ?? new Set(),
    stopped: resources?.stopped ?? false,
    renewalTimer,
    stopConsoleTimeTrackingSelectionSync,
    stopConsoleStatusLabelSync,
    stopConsoleListItemUpdateSync,
    stopConsoleStatusWatch,
    flushProjectCacheFolds: async () => {
      const results = await Promise.allSettled(
        [...projectCaches.repositories.values()].map((repository) =>
          repository.flushPendingFolds(),
        ),
      );
      const failed = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );
      if (failed !== undefined) throw failed.reason;
    },
    consoleSyncService: server.consoleSyncService,
    consoleWebPushTimer,
  });
  return server;
};

export const stopWebServer = async (server: http.Server): Promise<void> => {
  const resources = webServerResources.get(server);
  if (resources !== undefined) resources.stopped = true;
  if (resources?.renewalTimer !== null && resources?.renewalTimer !== undefined)
    clearInterval(resources.renewalTimer);
  if (
    resources?.consoleWebPushTimer !== null &&
    resources?.consoleWebPushTimer !== undefined
  )
    clearInterval(resources.consoleWebPushTimer);
  resources?.stopConsoleTimeTrackingSelectionSync?.();
  resources?.stopConsoleStatusLabelSync?.();
  resources?.stopConsoleListItemUpdateSync?.();
  resources?.stopConsoleStatusWatch?.();
  const closeServer = (
    target: http.Server | http2.Http2SecureServer,
    closeConnections: () => void,
  ): Promise<void> =>
    new Promise((resolve, reject) => {
      target.close((error) =>
        error && (!('code' in error) || error.code !== 'ERR_SERVER_NOT_RUNNING')
          ? reject(error)
          : resolve(),
      );
      closeConnections();
    });
  const secureServer = resources?.httpsServer;
  const pendingSecureServers = [
    ...(resources?.pendingHttpsServers ?? []),
  ].filter((pendingServer) => pendingServer !== secureServer);
  await Promise.all([
    terminateDashboardComposeWorkers(),
    closeServer(server, () => server.closeAllConnections()),
    ...(secureServer == null
      ? []
      : [
          closeServer(secureServer, () => {
            for (const socket of secureServerSockets.get(secureServer) ?? [])
              socket.destroy();
          }),
        ]),
    ...pendingSecureServers.map((pendingServer) =>
      closeServer(pendingServer, () => {
        for (const socket of secureServerSockets.get(pendingServer) ?? [])
          socket.destroy();
      }),
    ),
  ]);
  const flushed = await Promise.allSettled([
    Promise.resolve().then(() => resources?.consoleSyncService.flush()),
    Promise.resolve().then(() => resources?.flushProjectCacheFolds()),
  ]);
  const failure = flushed.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  );
  if (failure !== undefined) throw failure.reason;
};

export const drainWebServer = async (
  server: http.Server,
  options: { timeoutMs: number },
): Promise<void> => {
  const state = serverDrainStates.get(server);
  if (state !== undefined) state.draining = true;
  server.close();
  webServerResources.get(server)?.httpsServer?.close();
  const deadline = Date.now() + Math.max(0, options.timeoutMs);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
  });
  if (state !== undefined) {
    await Promise.race([
      Promise.all(Array.from(state.operations, (entry) => entry.done)),
      timeout,
    ]);
  }
  await Promise.race([stopWebServer(server), timeout]);
  if (timer !== undefined) clearTimeout(timer);
};
