import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  ATTACHMENT_UPLOAD_BROWSER_ABORT_MS,
  ConsoleAttachmentPermanentFailureError,
} from '../../lib/consoleApi';
import { resolveListContinuationOnKeyDown } from '../../lib/listContinuation';
import { uploadingPlaceholderFor } from '../../lib/pendingUploads';
import { failedSubmitAutoRetryDelayMs } from '../../logic/failedSubmitAutoRetry';
import type { ConsoleComment } from '../../logic/types';

export type ConsoleCommentSubmitResult = ConsoleComment | 'held_offline';

export type ConsoleCommentComposerProps = {
  initiallyOpen: boolean;
  initialDraft?: string;
  onSubmit: (body: string) => Promise<ConsoleCommentSubmitResult>;
  onDraftChange?: (draft: string) => void;
  onSubmitAndMoveToAwaitingWorkspace?: (
    body: string,
  ) => Promise<ConsoleCommentSubmitResult>;
  onOkAndAwaitingWorkspace?: () => void;
  onUploadFile?: (
    files: File | File[],
    options?: {
      isRetry?: boolean;
      placeholderOrdinals?: number[];
    },
  ) => Promise<string>;
  onRetryHeldUpload?: (heldId: string) => Promise<string>;
  onOpenChange?: (open: boolean) => void;
  clearDraftRevision?: number;
  statusResetRevision?: number;
  newCommentNotice?: boolean;
};

type ComposerStatus =
  { kind: 'idle' } | { kind: 'posting' } | { kind: 'error'; message: string };

type UploadEntry = {
  fileName: string;
  ordinal: number;
  sequence: number;
  placed: boolean;
};
type UploadRecord = { postSubmitted: boolean; entries: UploadEntry[] };
type StashedMarkdown = {
  ordinal: number;
  sequence: number;
  markdown: string | null;
};

type UploadStatus =
  | { kind: 'idle' }
  | { kind: 'uploading'; fileName: string }
  | { kind: 'waiting'; fileName: string; retryNotBeforeEpochMs: number }
  | { kind: 'error'; message: string };

export const appendAttachmentMarkdown = (
  draft: string,
  markdown: string,
): string => {
  if (draft.length === 0) {
    return `${markdown}\n`;
  }
  if (draft.endsWith('\n')) {
    return `${draft}${markdown}\n`;
  }
  return `${draft}\n${markdown}\n`;
};

export const insertUploadPlaceholder = (
  draft: string,
  fileName: string,
  ordinal = 1,
): string => {
  const placeholder = uploadingPlaceholderFor(fileName, ordinal);
  const prefix = draft.length === 0 ? '' : draft.replace(/\n*$/, '\n');
  const encodedFileName = encodeURIComponent(fileName);
  const hasPlaceholderForFile = [
    ...draft.matchAll(/!\[uploading ([^\]]+?)(?: \(\d+\))?\]\(\)/g),
  ].some((match) => match[1] === encodedFileName);
  return `${prefix}${hasPlaceholderForFile ? '' : '\n\n\n'}${placeholder}\n`;
};

export const replacePlaceholderWithMarkdown = (
  draft: string,
  fileName: string,
  markdown: string,
  ordinal = 1,
): string => {
  const placeholder = uploadingPlaceholderFor(fileName, ordinal);
  const index = draft.indexOf(placeholder);
  if (index === -1) {
    return appendAttachmentMarkdown(draft, markdown);
  }
  return (
    draft.slice(0, index) + markdown + draft.slice(index + placeholder.length)
  );
};

const indexOfOccurrence = (
  draft: string,
  target: string,
  occurrence: number,
): number => {
  let index = -1;
  for (let found = 0; found <= occurrence; found += 1) {
    index = draft.indexOf(target, index + 1);
    if (index === -1) {
      return -1;
    }
  }
  return index;
};

const replaceAttachmentMarkdown = (
  draft: string,
  currentMarkdown: string,
  markdown: string,
  occurrence = 0,
): string => {
  const index = indexOfOccurrence(draft, currentMarkdown, occurrence);
  if (index === -1) {
    return draft;
  }
  return (
    draft.slice(0, index) +
    markdown +
    draft.slice(index + currentMarkdown.length)
  );
};

export const removePlaceholder = (
  draft: string,
  fileName: string,
  occurrence: 'first' | 'last' | number = 'first',
  ordinal = 1,
): string => {
  const placeholder = uploadingPlaceholderFor(fileName, ordinal);
  const index =
    occurrence === 'last'
      ? draft.lastIndexOf(placeholder)
      : typeof occurrence === 'number'
        ? indexOfOccurrence(draft, placeholder, occurrence)
        : draft.indexOf(placeholder);
  if (index === -1) {
    return draft;
  }
  let start = index;
  let newlinesRemoved = 0;
  while (newlinesRemoved < 3 && start > 0 && draft[start - 1] === '\n') {
    start--;
    newlinesRemoved++;
  }
  const trailingNewline = draft[index + placeholder.length] === '\n' ? 1 : 0;
  const end = index + placeholder.length + trailingNewline;
  return draft.slice(0, start) + draft.slice(end);
};

export const ConsoleCommentComposer = ({
  initiallyOpen,
  initialDraft,
  onSubmit,
  onDraftChange,
  onSubmitAndMoveToAwaitingWorkspace,
  onOkAndAwaitingWorkspace,
  onUploadFile,
  onRetryHeldUpload,
  onOpenChange,
  clearDraftRevision,
  statusResetRevision,
  newCommentNotice = false,
}: ConsoleCommentComposerProps) => {
  const [open, setOpen] = useState<boolean>(initiallyOpen);
  const initialDraftValue = initialDraft ?? '';
  const initialDisplayDraft = initialDraftValue;
  const [draft, setDraft] = useState<string>(initialDisplayDraft);
  const draftRef = useRef<string>(initialDisplayDraft);
  const lastClearDraftRevisionRef = useRef(clearDraftRevision);
  const pendingSubmittedBodyRef = useRef<string | null>(null);
  const lastSubmittedBodyRef = useRef<string | null>(null);
  const uploadedMarkdownStashRef = useRef(new Map<string, StashedMarkdown[]>());
  const preserveLocalDraftRef = useRef(false);
  const isMountedRef = useRef(true);
  const draftGenerationRef = useRef(0);
  const uploadRetryAttemptsRef = useRef(new Map<string, number>());
  const uploadRetryTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(
    new Set(),
  );
  const onDraftChangeRef = useRef(onDraftChange);
  const draftUpdatePendingRef = useRef<string | null>(null);
  onDraftChangeRef.current = onDraftChange;
  const updateDraft = useCallback(
    (nextDraft: string, reportToParent = true): void => {
      if (!isMountedRef.current) {
        return;
      }
      draftRef.current = nextDraft;
      draftUpdatePendingRef.current = reportToParent ? nextDraft : null;
      setDraft(nextDraft);
      if (reportToParent) {
        onDraftChangeRef.current?.(nextDraft);
      }
    },
    [],
  );
  const clearUploadRetryTimers = useCallback((): void => {
    for (const timer of uploadRetryTimersRef.current) {
      clearTimeout(timer);
    }
    uploadRetryTimersRef.current.clear();
  }, []);
  useEffect(() => {
    if (
      clearDraftRevision !== undefined &&
      clearDraftRevision !== lastClearDraftRevisionRef.current
    ) {
      lastClearDraftRevisionRef.current = clearDraftRevision;
      draftGenerationRef.current += 1;
      clearUploadRetryTimers();
      uploadedMarkdownStashRef.current.clear();
      updateDraft('', true);
    }
  }, [clearDraftRevision, clearUploadRetryTimers, updateDraft]);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    onDraftChangeRef.current?.(draftRef.current);
  }, []);
  useEffect(() => {
    if (
      pendingSubmittedBodyRef.current !== null ||
      initialDraftValue === lastSubmittedBodyRef.current
    ) {
      return;
    }
    if (preserveLocalDraftRef.current) {
      if (initialDraftValue === draftRef.current) {
        preserveLocalDraftRef.current = false;
      }
      return;
    }
    if (draftUpdatePendingRef.current !== null) {
      if (initialDraftValue === draftUpdatePendingRef.current) {
        draftUpdatePendingRef.current = null;
      }
      return;
    }
    if (initialDraftValue.length === 0 && draftRef.current.length > 0) {
      return;
    }
    if (initialDraftValue !== draftRef.current) {
      const nextDraft = initialDraftValue;
      updateDraft(nextDraft, false);
    }
  }, [initialDraftValue, updateDraft]);
  const [status, setStatus] = useState<ComposerStatus>({ kind: 'idle' });
  const [uploadStatus, setUploadStatus] = useState<UploadStatus>({
    kind: 'idle',
  });
  useEffect(() => {
    if (statusResetRevision === undefined) return;
    setStatus({ kind: 'idle' });
    setUploadStatus({ kind: 'idle' });
  }, [statusResetRevision]);
  const inFlightUploadCountRef = useRef(0);
  const pendingUploadRecordsRef = useRef(new Set<UploadRecord>());
  const uploadSequenceRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const cursorToRestoreRef = useRef<{ start: number; end: number } | null>(
    null,
  );
  const onRetryHeldUploadRef = useRef(onRetryHeldUpload);
  onRetryHeldUploadRef.current = onRetryHeldUpload;

  const armHeldUploadRetries = useCallback((): void => {
    const retryGeneration = draftGenerationRef.current;
    const heldMarkers = [
      ...draftRef.current.matchAll(
        /!\[held upload ([^\]]+)\]\(held-attachment:([^)]+)\)/g,
      ),
    ];
    const heldIds = [
      ...new Set(
        heldMarkers.flatMap((match) =>
          match[2] === undefined ? [] : [match[2]],
        ),
      ),
    ];
    const scheduleRetry = (
      heldId: string,
      retryAtEpochMs: number,
      attempt: number,
    ): void => {
      if (!isMountedRef.current) {
        return;
      }
      const retryTimer = globalThis.setTimeout(
        () => {
          uploadRetryTimersRef.current.delete(retryTimer);
          if (draftGenerationRef.current !== retryGeneration) {
            return;
          }
          const retryHeldUpload = onRetryHeldUploadRef.current;
          if (retryHeldUpload === undefined) {
            return;
          }
          const heldMarker = heldMarkers.find((match) => match[2] === heldId);
          if (
            heldMarker === undefined ||
            !draftRef.current.includes(heldMarker[0])
          ) {
            return;
          }
          void Promise.resolve(retryHeldUpload(heldId))
            .then((rawResult) => {
              if (draftGenerationRef.current !== retryGeneration) {
                return;
              }
              let result: {
                fileName?: string;
                status?: string;
                markdown?: string;
                error?: string;
                permanent?: boolean;
                rateLimited?: boolean;
                retryNotBeforeEpochMs?: number;
              } = {};
              try {
                const parsed: unknown = JSON.parse(rawResult);
                if (Array.isArray(parsed) && parsed[0] !== null) {
                  result = parsed[0] as typeof result;
                }
              } catch {
                result = { error: 'failed to upload file' };
              }
              const marker = heldMarkers.find((match) => match[2] === heldId);
              const currentMarkdown = marker?.[0];
              if (
                result.status === 'uploaded' &&
                typeof result.markdown === 'string' &&
                currentMarkdown !== undefined
              ) {
                const nextDraft = replaceAttachmentMarkdown(
                  draftRef.current,
                  currentMarkdown,
                  result.markdown,
                );
                updateDraft(nextDraft);
                return;
              }
              if (result.permanent === true) {
                setStatus({
                  kind: 'error',
                  message: `${result.fileName ?? 'held upload'}: ${result.error ?? 'failed to upload file'}`,
                });
                return;
              }
              if (result.rateLimited === true) {
                const nextRetryAt =
                  result.retryNotBeforeEpochMs ??
                  Date.now() + failedSubmitAutoRetryDelayMs(0);
                setUploadStatus({
                  kind: 'waiting',
                  fileName: result.fileName ?? 'held upload',
                  retryNotBeforeEpochMs: nextRetryAt,
                });
                scheduleRetry(heldId, nextRetryAt, attempt);
                return;
              }
              const nextAttempt = attempt + 1;
              uploadRetryAttemptsRef.current.set(heldId, nextAttempt);
              if (nextAttempt < 5) {
                scheduleRetry(
                  heldId,
                  Date.now() + failedSubmitAutoRetryDelayMs(nextAttempt - 1),
                  nextAttempt,
                );
                return;
              }
              setUploadStatus({
                kind: 'error',
                message: `${result.fileName ?? 'held upload'}: ${result.error ?? 'failed to upload file'}`,
              });
            })
            .catch((error: unknown) => {
              if (draftGenerationRef.current !== retryGeneration) {
                return;
              }
              const nextAttempt = attempt + 1;
              uploadRetryAttemptsRef.current.set(heldId, nextAttempt);
              if (nextAttempt < 5) {
                scheduleRetry(
                  heldId,
                  Date.now() + failedSubmitAutoRetryDelayMs(nextAttempt - 1),
                  nextAttempt,
                );
                return;
              }
              setUploadStatus({
                kind: 'error',
                message:
                  error instanceof Error
                    ? error.message
                    : 'failed to upload file',
              });
            });
        },
        Math.max(0, retryAtEpochMs - Date.now()),
      );
      uploadRetryTimersRef.current.add(retryTimer);
    };
    for (const heldId of heldIds) {
      scheduleRetry(
        heldId,
        Date.now() + failedSubmitAutoRetryDelayMs(0),
        uploadRetryAttemptsRef.current.get(heldId) ?? 0,
      );
    }
  }, [updateDraft]);

  useEffect(() => {
    if (onRetryHeldUploadRef.current === undefined) {
      return;
    }
    armHeldUploadRetries();
  }, [armHeldUploadRetries]);

  useEffect(
    () => () => {
      clearUploadRetryTimers();
    },
    [clearUploadRetryTimers],
  );

  useLayoutEffect(() => {
    if (cursorToRestoreRef.current !== null && textareaRef.current !== null) {
      textareaRef.current.setSelectionRange(
        cursorToRestoreRef.current.start,
        cursorToRestoreRef.current.end,
      );
      cursorToRestoreRef.current = null;
    }
  });

  const saveCursorPosition = (): void => {
    if (textareaRef.current !== null) {
      cursorToRestoreRef.current = {
        start: textareaRef.current.selectionStart,
        end: textareaRef.current.selectionEnd,
      };
    }
  };

  const submit = async (action: 'comment' | 'move'): Promise<void> => {
    const body = draft.trim();
    if (body.length === 0 || status.kind === 'posting') {
      return;
    }
    draftGenerationRef.current += 1;
    for (const record of pendingUploadRecordsRef.current) {
      record.postSubmitted = true;
    }
    clearUploadRetryTimers();
    uploadedMarkdownStashRef.current.clear();
    setUploadStatus({ kind: 'idle' });
    const hasUnresolvedUpload = body.includes('![uploading ');
    if (hasUnresolvedUpload) {
      updateDraft('');
    }
    setStatus({ kind: 'posting' });
    pendingSubmittedBodyRef.current = body;
    lastSubmittedBodyRef.current = body;
    try {
      if (
        action === 'move' &&
        onSubmitAndMoveToAwaitingWorkspace !== undefined
      ) {
        await onSubmitAndMoveToAwaitingWorkspace(body);
      } else {
        await onSubmit(body);
      }
      if (!hasUnresolvedUpload) {
        const draftUnchanged = draftRef.current.trim() === body;
        if (draftUnchanged) {
          updateDraft('');
        } else {
          preserveLocalDraftRef.current = true;
        }
      }
      pendingSubmittedBodyRef.current = null;
      uploadedMarkdownStashRef.current.clear();
      setStatus({ kind: 'idle' });
    } catch (error) {
      pendingSubmittedBodyRef.current = null;
      for (const record of pendingUploadRecordsRef.current) {
        record.postSubmitted = false;
      }
      if (hasUnresolvedUpload) {
        const restoredText =
          draftRef.current.trim().length === 0
            ? body
            : `${body}\n\n${draftRef.current}`;
        const remainingStash = new Map(
          [...uploadedMarkdownStashRef.current].map(
            ([fileName, markdowns]) =>
              [fileName, [...markdowns]] as [string, StashedMarkdown[]],
          ),
        );
        const restoredDraft = restoredText.replace(
          /!\[uploading ([^\]]+?)(?: \((\d+)\))?\]\(\)/g,
          (placeholder, encodedFileName: string, ordinalText?: string) => {
            const fileName = decodeURIComponent(encodedFileName);
            const ordinal = Number(ordinalText ?? 1);
            const stash = remainingStash.get(fileName);
            const stashed = stash?.find((entry) => entry.ordinal === ordinal);
            if (stashed === undefined) {
              return placeholder;
            }
            stash?.splice(stash.indexOf(stashed), 1);
            return stashed.markdown ?? '';
          },
        );
        uploadedMarkdownStashRef.current = new Map(
          [...remainingStash].filter(
            ([fileName, markdowns]) =>
              markdowns.length > 0 &&
              restoredText.includes(uploadingPlaceholderFor(fileName)),
          ),
        );
        updateDraft(restoredDraft);
      }
      armHeldUploadRetries();
      setStatus({
        kind: 'error',
        message: error instanceof Error ? error.message : 'failed to post',
      });
    }
  };

  const settleIdleUploadStatus = (): void => {
    if (inFlightUploadCountRef.current <= 1) {
      setUploadStatus((previous) =>
        previous.kind === 'error' ? previous : { kind: 'idle' },
      );
    }
  };

  const nextPlaceholderOrdinal = (
    draft: string,
    fileName: string,
    reservedOrdinals: Set<number>,
  ): number => {
    for (let ordinal = 1; ; ordinal += 1) {
      if (reservedOrdinals.has(ordinal)) continue;
      if (draft.includes(uploadingPlaceholderFor(fileName, ordinal))) continue;
      if (
        [...pendingUploadRecordsRef.current].some((record) =>
          record.entries.some(
            (entry) =>
              !entry.placed &&
              entry.fileName === fileName &&
              entry.ordinal === ordinal,
          ),
        )
      ) {
        continue;
      }
      if (
        uploadedMarkdownStashRef.current
          .get(fileName)
          ?.some((entry) => entry.ordinal === ordinal)
      ) {
        continue;
      }
      return ordinal;
    }
  };

  const uploadFilesWithoutTracking = async (
    files: File[],
    heldAttachments: (
      { fileName: string; markdown: string; ordinal: number } | undefined
    )[],
    isRetry: boolean,
    record: UploadRecord,
    placeholderOrdinals: number[],
  ): Promise<void> => {
    if (onUploadFile === undefined || files.length === 0) {
      return;
    }
    const uploadGeneration = draftGenerationRef.current;
    let draftWithPlaceholders = draftRef.current;
    for (const [index, file] of files.entries()) {
      if (heldAttachments[index] !== undefined) {
        continue;
      }
      saveCursorPosition();
      draftWithPlaceholders = insertUploadPlaceholder(
        draftWithPlaceholders,
        file.name,
        placeholderOrdinals[index] ?? 1,
      );
    }
    setUploadStatus({
      kind: 'uploading',
      fileName: files.map((file) => file.name).join(', '),
    });
    try {
      if (draftGenerationRef.current !== uploadGeneration) {
        settleIdleUploadStatus();
        return;
      }
      const uploadOptions = placeholderOrdinals.some((ordinal) => ordinal > 1)
        ? { ...(isRetry ? { isRetry: true } : {}), placeholderOrdinals }
        : isRetry
          ? { isRetry: true }
          : undefined;
      const uploadInput = files.length === 1 ? files[0] : files;
      const uploadPromise =
        uploadOptions === undefined
          ? onUploadFile(uploadInput)
          : onUploadFile(uploadInput, uploadOptions);
      updateDraft(draftWithPlaceholders);
      const rawResult = await Promise.race([
        uploadPromise,
        new Promise<string>((_, reject) =>
          globalThis.setTimeout(
            () => reject(new Error('upload timed out')),
            ATTACHMENT_UPLOAD_BROWSER_ABORT_MS,
          ),
        ),
      ]);
      let results: {
        fileName: string;
        status: 'uploaded' | 'held' | 'failed';
        markdown?: string;
        error?: string;
        rateLimited?: boolean;
        retryNotBeforeEpochMs?: number;
      }[];
      try {
        const parsed: unknown = JSON.parse(rawResult);
        results = Array.isArray(parsed) ? parsed : [];
      } catch {
        results = files.map((file) => ({
          fileName: file.name,
          status: 'uploaded',
          markdown: rawResult,
        }));
      }
      const failedUploads: { fileName: string; error: string }[] = [];
      const rateLimitedUploads: {
        index: number;
        fileName: string;
        retryNotBeforeEpochMs: number;
      }[] = [];
      const nextHeldAttachments: (
        { fileName: string; markdown: string; ordinal: number } | undefined
      )[] = [];
      files.forEach((file, index) => {
        const result = results[index];
        const heldAttachment = heldAttachments[index];
        const entry = record.entries[index];
        const ordinal = entry?.ordinal ?? placeholderOrdinals[index] ?? 1;
        const currentMarkdown =
          heldAttachment?.markdown ??
          uploadingPlaceholderFor(file.name, ordinal);
        const isStillInDraft = draftRef.current.includes(currentMarkdown);
        entry.placed = true;
        if (
          (record.postSubmitted ||
            (draftGenerationRef.current !== uploadGeneration &&
              !isStillInDraft)) &&
          result?.status !== 'uploaded' &&
          result?.status !== 'held'
        ) {
          if (record.postSubmitted) {
            const stashed =
              uploadedMarkdownStashRef.current.get(file.name) ?? [];
            uploadedMarkdownStashRef.current.set(
              file.name,
              [
                ...stashed,
                { ordinal, sequence: entry.sequence, markdown: null },
              ].sort((left, right) => left.sequence - right.sequence),
            );
          }
          return;
        }
        if (
          (result?.status === 'uploaded' || result?.status === 'held') &&
          typeof result.markdown === 'string'
        ) {
          if (record.postSubmitted || !isStillInDraft) {
            const stashed =
              uploadedMarkdownStashRef.current.get(file.name) ?? [];
            uploadedMarkdownStashRef.current.set(
              file.name,
              [
                ...stashed,
                {
                  ordinal,
                  sequence: entry.sequence,
                  markdown: result.markdown,
                },
              ].sort((left, right) => left.sequence - right.sequence),
            );
            return;
          }
          saveCursorPosition();
          const nextDraft = replaceAttachmentMarkdown(
            draftRef.current,
            currentMarkdown,
            result.markdown,
            0,
          );
          const normalizedNextDraft =
            result.status === 'held'
              ? nextDraft.replace(/^\n+/, '')
              : nextDraft;
          updateDraft(normalizedNextDraft);
          if (
            result.status === 'held' &&
            typeof result.retryNotBeforeEpochMs === 'number'
          ) {
            nextHeldAttachments[index] = {
              fileName: file.name,
              markdown: result.markdown,
              ordinal,
            };
            rateLimitedUploads.push({
              index,
              fileName: file.name,
              retryNotBeforeEpochMs: result.retryNotBeforeEpochMs,
            });
          }
        } else {
          const error = result?.error ?? 'failed to upload file';
          if (result?.rateLimited === true) {
            if (!uploadRetryAttemptsRef.current.has(file.name)) {
              uploadRetryAttemptsRef.current.set(file.name, 1);
            }
            if (heldAttachment !== undefined) {
              nextHeldAttachments[index] = heldAttachment;
            }
            rateLimitedUploads.push({
              index,
              fileName: file.name,
              retryNotBeforeEpochMs:
                result.retryNotBeforeEpochMs ??
                Date.now() + failedSubmitAutoRetryDelayMs(0),
            });
            if (isStillInDraft && heldAttachment === undefined) {
              saveCursorPosition();
              const nextDraft = removePlaceholder(
                draftRef.current,
                file.name,
                'first',
                ordinal,
              );
              const normalizedNextDraft = nextDraft.replace(/^\n+/, '');
              updateDraft(normalizedNextDraft);
            }
            return;
          }
          failedUploads.push({ fileName: file.name, error });
          if (!isStillInDraft) {
            return;
          }
          saveCursorPosition();
          const nextDraft = removePlaceholder(
            draftRef.current,
            file.name,
            'first',
            ordinal,
          );
          updateDraft(nextDraft);
        }
      });
      if (rateLimitedUploads.length > 0) {
        const retryNotBeforeEpochMs = Math.max(
          ...rateLimitedUploads.map((upload) => upload.retryNotBeforeEpochMs),
        );
        setUploadStatus({
          kind: 'waiting',
          fileName: rateLimitedUploads
            .map((upload) => upload.fileName)
            .join(', '),
          retryNotBeforeEpochMs,
        });
        const retryGroups = new Map<number, number[]>();
        for (const upload of rateLimitedUploads) {
          const indexes = retryGroups.get(upload.retryNotBeforeEpochMs) ?? [];
          indexes.push(upload.index);
          retryGroups.set(upload.retryNotBeforeEpochMs, indexes);
        }
        if (isMountedRef.current) {
          for (const [retryAtEpochMs, indexes] of retryGroups) {
            const retryFiles = indexes.map((index) => files[index] as File);
            const retryHeldAttachments = indexes.map(
              (index) => nextHeldAttachments[index],
            );
            const retryTimer = globalThis.setTimeout(
              () => {
                uploadRetryTimersRef.current.delete(retryTimer);
                if (draftGenerationRef.current !== uploadGeneration) {
                  return;
                }
                void uploadFiles(
                  retryFiles,
                  retryHeldAttachments,
                  true,
                  indexes.map((index) => placeholderOrdinals[index] ?? 1),
                );
              },
              Math.max(0, retryAtEpochMs - Date.now()),
            );
            uploadRetryTimersRef.current.add(retryTimer);
          }
        }
      } else {
        if (failedUploads.length === 0) {
          settleIdleUploadStatus();
        } else {
          setUploadStatus({
            kind: 'error',
            message:
              failedUploads.length === 1
                ? failedUploads[0].error
                : failedUploads
                    .map(({ fileName, error }) => `${fileName}: ${error}`)
                    .join('; '),
          });
        }
      }
    } catch (error) {
      if (draftGenerationRef.current !== uploadGeneration) {
        settleIdleUploadStatus();
        return;
      }
      let retryAttempts = 0;
      if (!(error instanceof ConsoleAttachmentPermanentFailureError)) {
        retryAttempts =
          Math.max(
            ...files.map(
              (file) => uploadRetryAttemptsRef.current.get(file.name) ?? 0,
            ),
          ) + 1;
        for (const file of files) {
          uploadRetryAttemptsRef.current.set(file.name, retryAttempts);
        }
        if (retryAttempts < 5 && isMountedRef.current) {
          const retryTimer = globalThis.setTimeout(
            () => {
              uploadRetryTimersRef.current.delete(retryTimer);
              if (draftGenerationRef.current !== uploadGeneration) {
                return;
              }
              void uploadFiles(
                files,
                heldAttachments,
                true,
                placeholderOrdinals,
              );
            },
            failedSubmitAutoRetryDelayMs(Math.max(0, retryAttempts - 2)),
          );
          uploadRetryTimersRef.current.add(retryTimer);
        }
      }
      saveCursorPosition();
      files.forEach((file, index) => {
        const entry = record.entries[index];
        if (entry === undefined) return;
        const ordinal = entry.ordinal;
        entry.placed = true;
        draftRef.current = removePlaceholder(
          draftRef.current,
          file.name,
          'first',
          ordinal,
        );
      });
      updateDraft(draftRef.current);
      setUploadStatus({
        kind: 'error',
        message:
          retryAttempts >= 5
            ? `${files.map((file) => file.name).join(', ')}: ${error instanceof Error ? error.message : 'failed to upload file'}`
            : error instanceof Error
              ? error.message
              : 'failed to upload file',
      });
    }
  };

  const uploadFiles = async (
    files: File[],
    heldAttachments: (
      { fileName: string; markdown: string; ordinal: number } | undefined
    )[] = [],
    isRetry = false,
    retryPlaceholderOrdinals?: number[],
  ): Promise<void> => {
    inFlightUploadCountRef.current += 1;
    let draftForOrdinalAllocation = draftRef.current;
    const placeholderOrdinals = files.map((file, index) => {
      const ordinal =
        retryPlaceholderOrdinals?.[index] ??
        heldAttachments[index]?.ordinal ??
        nextPlaceholderOrdinal(draftForOrdinalAllocation, file.name, new Set());
      if (heldAttachments[index] === undefined) {
        draftForOrdinalAllocation = insertUploadPlaceholder(
          draftForOrdinalAllocation,
          file.name,
          ordinal,
        );
      }
      return ordinal;
    });
    const record: UploadRecord = {
      postSubmitted: false,
      entries: files.map((file, index) => {
        uploadSequenceRef.current += 1;
        return {
          fileName: file.name,
          ordinal: placeholderOrdinals[index] ?? 1,
          sequence: uploadSequenceRef.current,
          placed: false,
        };
      }),
    };
    pendingUploadRecordsRef.current.add(record);
    try {
      await uploadFilesWithoutTracking(
        files,
        heldAttachments,
        isRetry,
        record,
        placeholderOrdinals,
      );
    } finally {
      pendingUploadRecordsRef.current.delete(record);
      inFlightUploadCountRef.current -= 1;
      if (inFlightUploadCountRef.current === 0) {
        setUploadStatus((previous) =>
          previous.kind === 'uploading' ? { kind: 'idle' } : previous,
        );
      }
    }
  };

  const isDraftEmpty = draft.trim().length === 0;
  return (
    <div className="console-composer">
      <button
        type="button"
        className="console-composer-toggle"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => {
            const next = !value;
            onOpenChange?.(next);
            return next;
          });
        }}
      >
        {open ? '✕ Close' : '💬 Add a comment'}
      </button>
      {open && (
        <div className="console-composer-form">
          {newCommentNotice && (
            <span
              role="status"
              aria-label="New comment arrived"
              className="console-composer-status"
            >
              New comment arrived
            </span>
          )}
          <textarea
            ref={textareaRef}
            className="console-composer-input"
            rows={3}
            placeholder="Leave a comment…"
            value={draft}
            onChange={(event) => updateDraft(event.target.value)}
            onKeyDown={(event) => {
              const textarea = event.currentTarget;
              const outcome = resolveListContinuationOnKeyDown(
                {
                  key: event.key,
                  isComposing: event.nativeEvent.isComposing,
                  keyCode: event.keyCode,
                  which: event.which,
                },
                textarea.value,
                textarea.selectionStart,
                textarea.selectionEnd,
              );
              if (!outcome.shouldApply) {
                return;
              }
              event.preventDefault();
              cursorToRestoreRef.current = {
                start: outcome.cursorPosition,
                end: outcome.cursorPosition,
              };
              updateDraft(outcome.value);
            }}
            onDragOver={(event) => {
              if (onUploadFile === undefined) {
                return;
              }
              event.preventDefault();
            }}
            onDrop={(event) => {
              if (onUploadFile === undefined) {
                return;
              }
              event.preventDefault();
              void uploadFiles(Array.from(event.dataTransfer.files));
            }}
            onPaste={(event) => {
              if (onUploadFile === undefined) {
                return;
              }
              const files = Array.from(event.clipboardData.files);
              if (files.length === 0) {
                return;
              }
              event.preventDefault();
              void uploadFiles(files);
            }}
          />
          {onUploadFile !== undefined && (
            <div className="console-composer-attach">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="console-composer-file-input"
                aria-label="Attach files"
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  void uploadFiles(files);
                }}
              />
              <button
                type="button"
                className="console-composer-attach-button"
                onClick={() => fileInputRef.current?.click()}
              >
                📎 Attach files
              </button>
              {uploadStatus.kind === 'uploading' && (
                <span className="console-composer-status">
                  Uploading {uploadStatus.fileName}…
                </span>
              )}
              {uploadStatus.kind === 'waiting' && (
                <span role="status" className="console-composer-status">
                  Upload waiting for{' '}
                  {new Date(uploadStatus.retryNotBeforeEpochMs).toISOString()}{' '}
                  UTC: {uploadStatus.fileName}
                </span>
              )}
              {uploadStatus.kind === 'error' && (
                <span
                  role="alert"
                  className="console-composer-status console-composer-error"
                >
                  Upload failed: {uploadStatus.message}
                </span>
              )}
            </div>
          )}
          <div className="console-composer-row">
            {status.kind === 'posting' && (
              <span className="console-composer-status">Posting…</span>
            )}
            {status.kind === 'error' && (
              <span
                role="alert"
                className="console-composer-status console-composer-error"
              >
                Failed: {status.message}
              </span>
            )}
            <button
              type="button"
              className="console-composer-submit"
              disabled={status.kind === 'posting' || isDraftEmpty}
              onClick={() => {
                void submit('comment');
              }}
            >
              Comment
            </button>
            {onOkAndAwaitingWorkspace !== undefined && (
              <button
                type="button"
                className="console-composer-submit"
                disabled={status.kind === 'posting'}
                onClick={onOkAndAwaitingWorkspace}
              >
                ok &amp; Awaiting Workspace
              </button>
            )}
            {onSubmitAndMoveToAwaitingWorkspace !== undefined && (
              <button
                type="button"
                className="console-composer-submit"
                disabled={status.kind === 'posting' || isDraftEmpty}
                onClick={() => {
                  void submit('move');
                }}
              >
                Comment & Awaiting Workspace
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
