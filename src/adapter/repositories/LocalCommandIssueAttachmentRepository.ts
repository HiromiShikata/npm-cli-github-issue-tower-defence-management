import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  IssueAttachmentRepository,
  IssueAttachmentUploadRequest,
  IssueAttachmentUploadResult,
} from '../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  GithubUserAssetUploadPort,
  resolveGithubUserAssetContentType,
} from './GithubUserAssetUploader';
import {
  createFfmpegVideoSplitter,
  GITHUB_VIDEO_ATTACHMENT_LIMIT_BYTES,
  isOversizedVideoAttachment,
  VideoSplitter,
  videoPartFileName,
  videoPartMaxBytes,
} from './videoAttachmentSplitter';

export const UPLOAD_COMMAND = 'upload-file-to-gh-issue';

export type IssueAttachmentGithubTokenResolver = (
  issueOrPullRequestUrl: string,
) => string;

export const ALLOWED_ATTACHMENT_EXTENSIONS = [
  '.png',
  '.gif',
  '.jpg',
  '.jpeg',
  '.webp',
  '.svg',
  '.mp4',
  '.mov',
  '.webm',
  '.pdf',
  '.docx',
  '.pptx',
  '.xlsx',
  '.xls',
  '.xlsm',
  '.odt',
  '.fodt',
  '.ods',
  '.fods',
  '.odp',
  '.fodp',
  '.odg',
  '.fodg',
  '.odf',
  '.rtf',
  '.doc',
  '.txt',
  '.md',
  '.copilotmd',
  '.csv',
  '.tsv',
  '.log',
  '.json',
  '.jsonc',
  '.c',
  '.cs',
  '.cpp',
  '.css',
  '.drawio',
  '.dmp',
  '.html',
  '.htm',
  '.java',
  '.js',
  '.ipynb',
  '.patch',
  '.php',
  '.cpuprofile',
  '.pdb',
  '.py',
  '.sh',
  '.sql',
  '.ts',
  '.tsx',
  '.xml',
  '.yaml',
  '.yml',
  '.debug',
  '.msg',
  '.eml',
  '.bmp',
  '.tif',
  '.tiff',
  '.mp3',
  '.wav',
  '.zip',
  '.gz',
  '.tgz',
] as const;

export const UPLOAD_SKIP_RECORDED_RATE_LIMIT_WAIT_ENV_NAME =
  'GH_UPLOAD_SKIP_RECORDED_RATE_LIMIT_WAIT';
export const UPLOAD_SKIP_RECORDED_RATE_LIMIT_WAIT_ENV_VALUE = '1';
export const UPLOAD_FILE_BASE_NAME = 'attachment';
export const UPLOAD_COMMAND_DEADLINE_MS = 300000;
export const ATTACHMENT_UPLOAD_BACKSTOP_TIMEOUT_MS =
  UPLOAD_COMMAND_DEADLINE_MS + 30000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

const redactToken = (text: string, resolve: () => string): string => {
  let token: string;
  try {
    token = resolve();
  } catch {
    return text;
  }
  return token.length === 0 ? text : text.split(token).join('[redacted]');
};

const RATE_LIMITED_HTTP_STATUS = 429;
const RATE_LIMITED_ERROR_MARKER = `HTTP ${RATE_LIMITED_HTTP_STATUS}`;
export const UPLOAD_RATE_LIMIT_RETRY_AFTER_MARKER =
  'UPLOAD_RATE_LIMIT_RETRY_AFTER';
const RATE_LIMIT_RETRY_AFTER_LINE_PATTERN = new RegExp(
  `^${UPLOAD_RATE_LIMIT_RETRY_AFTER_MARKER}\\t(\\d+(?:\\.\\d+)?)$`,
);
const NOT_RETRYABLE_UNTIL_PATTERN =
  /not retryable until (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\./g;

const PERMANENT_POLICY_FAILURE_PATTERNS = [
  /asset upload policy request\b.*?\bfailed with HTTP (\d{3})\b/,
  /asset upload policy request for\b.*?\bfailed with HTTP status (\d{3})\b/,
];

export const isPermanentAttachmentUploadFailure = (
  errorText: string,
): boolean =>
  PERMANENT_POLICY_FAILURE_PATTERNS.some((pattern) => {
    const match = pattern.exec(errorText);
    if (match === null) {
      return false;
    }
    const status = Number(match[1]);
    return (
      status >= 400 && status <= 499 && status !== RATE_LIMITED_HTTP_STATUS
    );
  });

const parseRetryAfterMarkerEpochMs = (
  line: string,
  nowEpochMs: number,
): number | null => {
  const match = RATE_LIMIT_RETRY_AFTER_LINE_PATTERN.exec(line);
  return match === null ? null : nowEpochMs + Number(match[1]) * 1000;
};

const parseNotRetryableUntilEpochMsList = (text: string): number[] =>
  Array.from(text.matchAll(NOT_RETRYABLE_UNTIL_PATTERN))
    .map((match) => Date.parse(match[1]))
    .filter((epochMs) => !Number.isNaN(epochMs));

const latestEpochMs = (epochMsList: number[]): number | null =>
  epochMsList.length === 0 ? null : Math.max(...epochMsList);

export const sanitizeAttachmentFileName = (fileName: string): string => {
  const base = fileName.split('/').pop() ?? '';
  const sanitized = base.replace(/[^A-Za-z0-9._-]/g, '_');
  return sanitized.length === 0 ? UPLOAD_FILE_BASE_NAME : sanitized;
};

export const resolveAttachmentExtension = (fileName: string): string => {
  const lower = sanitizeAttachmentFileName(fileName).toLowerCase();
  const matched = ALLOWED_ATTACHMENT_EXTENSIONS.find((extension) =>
    lower.endsWith(extension),
  );
  return matched === undefined ? '' : matched;
};

export const relabelAttachmentMarkdown = (
  markdown: string,
  label: string,
): string => {
  const match = /^(!?)\[[^\]]*\]\((.*)\)$/.exec(markdown);
  if (match === null) {
    return markdown;
  }
  return `${match[1]}[${label}](${match[2]})`;
};

const relabelBatchAttachmentMarkdown = (
  markdown: string,
  fileName: string,
): string => {
  const sanitizedFileName = sanitizeAttachmentFileName(fileName);
  const label =
    markdown.startsWith('![') && !/\.(png|jpe?g|gif|webp|svg)$/i.test(fileName)
      ? `${sanitizedFileName.replace(/\.[^.]*$/, '')}.png`
      : sanitizedFileName;
  return relabelAttachmentMarkdown(markdown, label);
};

export class LocalCommandIssueAttachmentRepository implements IssueAttachmentRepository {
  constructor(
    private readonly localCommandRunner: LocalCommandRunner,
    private readonly resolveGithubToken: IssueAttachmentGithubTokenResolver,
    private readonly temporaryDirectoryRoot: string = tmpdir(),
    private readonly writeLogLine: (line: string) => void = (line) =>
      console.error(line),
    private readonly nowEpochMs: () => number = () => Date.now(),
    private readonly videoAttachmentLimitBytes: number = GITHUB_VIDEO_ATTACHMENT_LIMIT_BYTES,
    splitVideoOrOfficialUploader:
      | VideoSplitter
      | GithubUserAssetUploadPort
      | null = createFfmpegVideoSplitter(localCommandRunner),
    officialUploader: GithubUserAssetUploadPort | null = null,
  ) {
    this.splitVideo =
      splitVideoOrOfficialUploader !== null &&
      'upload' in splitVideoOrOfficialUploader
        ? createFfmpegVideoSplitter(localCommandRunner)
        : (splitVideoOrOfficialUploader ??
          createFfmpegVideoSplitter(localCommandRunner));
    this.officialUploader =
      officialUploader !== null
        ? officialUploader
        : splitVideoOrOfficialUploader !== null &&
            'upload' in splitVideoOrOfficialUploader
          ? splitVideoOrOfficialUploader
          : null;
  }

  private readonly splitVideo: VideoSplitter;
  private readonly officialUploader: GithubUserAssetUploadPort | null;

  private async uploadPlainFilesAsBatch(
    issueOrPullRequestUrl: string,
    files: { fileName: string; content: Uint8Array }[],
  ): Promise<IssueAttachmentUploadResult[]> {
    const results = await this.uploadAttachment({
      issueOrPullRequestUrl,
      files,
    });
    if (typeof results === 'string') {
      throw new Error(
        `${UPLOAD_COMMAND} returned a single markdown for a batch`,
      );
    }
    return results;
  }

  private async uploadSplittingOversizedVideos(
    issueOrPullRequestUrl: string,
    files: { fileName: string; content: Uint8Array }[],
  ): Promise<IssueAttachmentUploadResult[]> {
    const directory = await mkdtemp(
      join(this.temporaryDirectoryRoot, 'console-attachment-split-'),
    );
    try {
      const isSplitTarget = (file: {
        fileName: string;
        content: Uint8Array;
      }): boolean =>
        isOversizedVideoAttachment(
          file.fileName,
          file.content.byteLength,
          this.videoAttachmentLimitBytes,
        );
      const plainFiles = files.filter((file) => !isSplitTarget(file));
      const plainResults =
        plainFiles.length === 0
          ? []
          : await this.uploadPlainFilesAsBatch(
              issueOrPullRequestUrl,
              plainFiles,
            );
      const results: IssueAttachmentUploadResult[] = [];
      let plainPosition = 0;
      for (const [index, file] of files.entries()) {
        if (isSplitTarget(file)) {
          results.push(
            await this.uploadSplitVideo(
              issueOrPullRequestUrl,
              file,
              index,
              directory,
            ),
          );
          continue;
        }
        results.push(plainResults[plainPosition]);
        plainPosition += 1;
      }
      return results;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async uploadSplitVideo(
    issueOrPullRequestUrl: string,
    file: { fileName: string; content: Uint8Array },
    index: number,
    directory: string,
  ): Promise<IssueAttachmentUploadResult> {
    let partPaths: string[];
    try {
      const inputPath = join(
        directory,
        `source-${index}${resolveAttachmentExtension(file.fileName)}`,
      );
      const outputDirectory = join(directory, `parts-${index}`);
      await writeFile(inputPath, file.content);
      await mkdir(outputDirectory);
      partPaths = await this.splitVideo({
        inputPath,
        outputDirectory,
        partMaxBytes: videoPartMaxBytes(this.videoAttachmentLimitBytes),
      });
    } catch (error) {
      const errorText = error instanceof Error ? error.message : String(error);
      this.logUploadFailure(
        issueOrPullRequestUrl,
        file.fileName,
        'none',
        errorText,
        false,
      );
      return {
        fileName: file.fileName,
        status: 'failed',
        error: `video split failed: ${errorText}`,
        permanent: false,
      };
    }
    const markdowns: string[] = [];
    for (const [position, partPath] of partPaths.entries()) {
      try {
        const [partResult] = await this.uploadPlainFilesAsBatch(
          issueOrPullRequestUrl,
          [
            {
              fileName: videoPartFileName(file.fileName, position + 1),
              content: await readFile(partPath),
            },
          ],
        );
        if (partResult.status === 'failed') {
          return {
            fileName: file.fileName,
            status: 'failed',
            error: `part ${position + 1} of ${partPaths.length} failed: ${partResult.error}`,
            permanent: partResult.permanent,
            ...(partResult.rateLimited !== undefined
              ? { rateLimited: partResult.rateLimited }
              : {}),
            ...(partResult.retryNotBeforeEpochMs !== undefined
              ? { retryNotBeforeEpochMs: partResult.retryNotBeforeEpochMs }
              : {}),
          };
        }
        markdowns.push(partResult.markdown);
      } catch (error) {
        const errorText =
          error instanceof Error ? error.message : String(error);
        this.logUploadFailure(
          issueOrPullRequestUrl,
          file.fileName,
          'none',
          errorText,
          false,
        );
        return {
          fileName: file.fileName,
          status: 'failed',
          error: `part ${position + 1} of ${partPaths.length} failed: ${errorText}`,
          permanent: false,
        };
      }
    }
    return {
      fileName: file.fileName,
      status: 'uploaded',
      markdown: markdowns.join('\n'),
    };
  }
  private logUploadFailure(
    issueOrPullRequestUrl: string,
    fileName: string,
    exitCode: number | 'none',
    errorText: string,
    permanent: boolean = isPermanentAttachmentUploadFailure(errorText),
  ): void {
    const singleLineErrorText = redactToken(errorText, () =>
      this.resolveGithubToken(issueOrPullRequestUrl),
    )
      .trim()
      .replace(/\s*[\r\n]+\s*/g, ' ');
    this.writeLogLine(
      `${new Date().toISOString()} console attachment upload failed: url=${issueOrPullRequestUrl} file=${fileName} exitCode=${exitCode} failureKind=${permanent ? 'permanent' : 'transient'} error=${singleLineErrorText}`,
    );
  }

  private async runUploadCommandLoggingRejection(
    issueOrPullRequestUrl: string,
    fileNames: string[],
    run: () => ReturnType<LocalCommandRunner['runCommand']>,
  ): ReturnType<LocalCommandRunner['runCommand']> {
    try {
      return await run();
    } catch (error) {
      const errorText = redactToken(
        error instanceof Error ? error.message : String(error),
        () => this.resolveGithubToken(issueOrPullRequestUrl),
      );
      for (const fileName of fileNames) {
        this.logUploadFailure(
          issueOrPullRequestUrl,
          fileName,
          'none',
          errorText,
        );
      }
      throw new Error(errorText, { cause: new Error(errorText) });
    }
  }

  async uploadAttachment(
    request: IssueAttachmentUploadRequest,
  ): Promise<IssueAttachmentUploadResult[] | string> {
    if (this.officialUploader === null) {
      return this.uploadUsingCommand(request);
    }
    const isBatchUpload = 'files' in request;
    const files = isBatchUpload
      ? request.files
      : [{ fileName: request.fileName, content: request.content }];
    const officialResults = new Map<number, IssueAttachmentUploadResult>();
    const commandFiles: {
      fileName: string;
      content: Uint8Array;
      index: number;
    }[] = [];
    for (const [index, file] of files.entries()) {
      const resolved = resolveGithubUserAssetContentType(
        file.fileName,
        file.content.byteLength,
      );
      if (resolved === null) {
        commandFiles.push({ ...file, index });
        continue;
      }
      const sanitizedName = sanitizeAttachmentFileName(file.fileName);
      const officialRequest = {
        issueOrPullRequestUrl: request.issueOrPullRequestUrl,
        token: this.resolveGithubToken(request.issueOrPullRequestUrl),
        fileName: sanitizedName,
        contentType: resolved.contentType,
        content: file.content,
      };
      Object.defineProperty(officialRequest, 'issueOrPullRequestUrl', {
        enumerable: false,
      });
      const outcome = await this.officialUploader.upload(officialRequest);
      if (outcome.status === 'uploaded') {
        officialResults.set(index, {
          fileName: file.fileName,
          status: 'uploaded',
          markdown:
            resolved.kind === 'video'
              ? `[${sanitizedName}](${outcome.assetUrl})`
              : relabelAttachmentMarkdown(
                  `![${sanitizedName}](${outcome.assetUrl})`,
                  sanitizedName.replace(/\.[^.]*$/, ''),
                ),
        });
      } else {
        this.writeLogLine(
          `${new Date().toISOString()} official attachment upload unavailable: url=${request.issueOrPullRequestUrl} file=${file.fileName} reason=${redactToken(outcome.reason, () => this.resolveGithubToken(request.issueOrPullRequestUrl))}`,
        );
        commandFiles.push({ ...file, index });
      }
    }
    if (commandFiles.length > 0) {
      const commandRequest: IssueAttachmentUploadRequest = isBatchUpload
        ? {
            issueOrPullRequestUrl: request.issueOrPullRequestUrl,
            files: commandFiles.map(({ fileName, content }) => ({
              fileName,
              content,
            })),
          }
        : {
            issueOrPullRequestUrl: request.issueOrPullRequestUrl,
            fileName: commandFiles[0].fileName,
            content: commandFiles[0].content,
          };
      const commandResult = await this.uploadUsingCommand(commandRequest);
      if (!isBatchUpload) return commandResult;
      const commandResults = Array.isArray(commandResult)
        ? commandResult
        : [
            {
              fileName: commandFiles[0].fileName,
              status: 'uploaded' as const,
              markdown: commandResult,
            },
          ];
      commandResults.forEach((result, position) => {
        officialResults.set(commandFiles[position].index, result);
      });
    }
    const results = files.map((_, index) => officialResults.get(index));
    if (isBatchUpload) {
      return results.filter(
        (result): result is IssueAttachmentUploadResult => result !== undefined,
      );
    }
    const result = results[0];
    if (result?.status === 'uploaded') return result.markdown;
    throw new Error(
      `${UPLOAD_COMMAND} failed with ${result?.error === undefined ? result?.status : redactToken(result.error, () => this.resolveGithubToken(request.issueOrPullRequestUrl))}`,
    );
  }

  private async uploadUsingCommand(
    request: IssueAttachmentUploadRequest,
  ): Promise<IssueAttachmentUploadResult[] | string> {
    const isBatchUpload = 'files' in request;
    const files = isBatchUpload
      ? request.files
      : [{ fileName: request.fileName, content: request.content }];
    if (
      files.some((file) =>
        isOversizedVideoAttachment(
          file.fileName,
          file.content.byteLength,
          this.videoAttachmentLimitBytes,
        ),
      )
    ) {
      const results = await this.uploadSplittingOversizedVideos(
        request.issueOrPullRequestUrl,
        files,
      );
      if (isBatchUpload) {
        return results;
      }
      const [result] = results;
      if (result.status === 'uploaded') {
        return result.markdown;
      }
      throw new Error(`${UPLOAD_COMMAND} failed: ${result.error}`);
    }
    const token = this.resolveGithubToken(request.issueOrPullRequestUrl);
    const directory = await mkdtemp(
      join(this.temporaryDirectoryRoot, 'console-attachment-'),
    );
    const filePaths = files.map((file, index) =>
      join(
        directory,
        `${UPLOAD_FILE_BASE_NAME}${isBatchUpload ? `-${index}` : ''}${resolveAttachmentExtension(file.fileName)}`,
      ),
    );
    try {
      await Promise.all(
        files.map((file, index) => writeFile(filePaths[index], file.content)),
      );
      if (!isBatchUpload) {
        const result = await this.runUploadCommandLoggingRejection(
          request.issueOrPullRequestUrl,
          [files[0].fileName],
          () =>
            this.localCommandRunner.runCommand(
              UPLOAD_COMMAND,
              [filePaths[0], request.issueOrPullRequestUrl],
              {
                env: {
                  GH_TOKEN: token,
                  [UPLOAD_SKIP_RECORDED_RATE_LIMIT_WAIT_ENV_NAME]:
                    UPLOAD_SKIP_RECORDED_RATE_LIMIT_WAIT_ENV_VALUE,
                },
              },
            ),
        );
        if (result.exitCode !== 0) {
          this.logUploadFailure(
            request.issueOrPullRequestUrl,
            files[0].fileName,
            result.exitCode,
            result.stderr,
          );
          throw new Error(
            `${UPLOAD_COMMAND} failed with exit code ${result.exitCode}: ${redactToken(result.stderr.trim(), () => token)}`,
          );
        }
        const markdown = result.stdout.trim();
        if (markdown.length === 0) {
          const noMarkdownMessage = `${UPLOAD_COMMAND} returned no markdown`;
          this.logUploadFailure(
            request.issueOrPullRequestUrl,
            files[0].fileName,
            result.exitCode,
            noMarkdownMessage,
          );
          throw new Error(noMarkdownMessage);
        }
        return relabelAttachmentMarkdown(
          markdown,
          sanitizeAttachmentFileName(files[0].fileName),
        );
      }
      const result = await this.runUploadCommandLoggingRejection(
        request.issueOrPullRequestUrl,
        files.map((file) => file.fileName),
        () =>
          this.localCommandRunner.runCommand(
            UPLOAD_COMMAND,
            [
              '--output-format=jsonl',
              ...filePaths,
              request.issueOrPullRequestUrl,
            ],
            {
              env: {
                GH_TOKEN: token,
                [UPLOAD_SKIP_RECORDED_RATE_LIMIT_WAIT_ENV_NAME]:
                  UPLOAD_SKIP_RECORDED_RATE_LIMIT_WAIT_ENV_VALUE,
              },
              timeout: ATTACHMENT_UPLOAD_BACKSTOP_TIMEOUT_MS,
              killSignal: 'SIGTERM',
              killProcessGroup: true,
            },
          ),
      );
      const records = new Map<
        string,
        { status: string; markdown?: string; error?: string }
      >();
      const retryAfterEpochMsList: number[] = [];
      for (const line of result.stdout
        .split('\n')
        .map((value) => value.trim())
        .filter(Boolean)) {
        const retryAfterEpochMs = parseRetryAfterMarkerEpochMs(
          line,
          this.nowEpochMs(),
        );
        if (retryAfterEpochMs !== null) {
          retryAfterEpochMsList.push(retryAfterEpochMs);
          continue;
        }
        try {
          const record: unknown = JSON.parse(line);
          if (isRecord(record) && typeof record.filePath === 'string') {
            records.set(record.filePath, {
              status:
                'status' in record && typeof record.status === 'string'
                  ? record.status
                  : '',
              ...(typeof record.markdown === 'string'
                ? { markdown: record.markdown }
                : {}),
              ...(typeof record.error === 'string'
                ? { error: record.error }
                : {}),
            });
          }
        } catch {
          continue;
        }
      }
      const fallbackError =
        result.stderr.trim() ||
        `${UPLOAD_COMMAND} failed with exit code ${result.exitCode}`;
      const results: IssueAttachmentUploadResult[] = files.map(
        (file, index) => {
          const record = records.get(filePaths[index]);
          if (
            record?.status === 'uploaded' &&
            typeof record.markdown === 'string'
          ) {
            return {
              fileName: file.fileName,
              status: 'uploaded' as const,
              markdown: relabelBatchAttachmentMarkdown(
                record.markdown,
                file.fileName,
              ),
            };
          }
          const error = redactToken(
            record?.error ?? fallbackError,
            () => token,
          );
          const permanent =
            record?.error !== undefined &&
            isPermanentAttachmentUploadFailure(record.error);
          const rateLimited =
            !permanent &&
            (error.includes(RATE_LIMITED_ERROR_MARKER) ||
              result.stderr.includes(RATE_LIMITED_ERROR_MARKER));
          const retryNotBeforeEpochMs = rateLimited
            ? latestEpochMs([
                ...retryAfterEpochMsList,
                ...parseNotRetryableUntilEpochMsList(result.stderr),
                ...parseNotRetryableUntilEpochMsList(error),
              ])
            : null;
          this.logUploadFailure(
            request.issueOrPullRequestUrl,
            file.fileName,
            result.exitCode,
            error,
            permanent,
          );
          return {
            fileName: file.fileName,
            status: 'failed' as const,
            error,
            permanent,
            ...(rateLimited ? { rateLimited } : {}),
            ...(retryNotBeforeEpochMs !== null
              ? { retryNotBeforeEpochMs }
              : {}),
          };
        },
      );
      if (!isBatchUpload) {
        const result = results[0];
        if (result?.status === 'uploaded') return result.markdown;
        throw new Error(
          `${UPLOAD_COMMAND} failed with exit code ${result?.error === undefined ? result?.status : redactToken(result.error, () => token)}`,
        );
      }
      return results;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
