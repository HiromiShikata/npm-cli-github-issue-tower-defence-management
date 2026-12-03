import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

if (typeof File.prototype.arrayBuffer !== 'function') {
  Object.defineProperty(File.prototype, 'arrayBuffer', {
    value(this: Blob): Promise<ArrayBuffer> {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(this);
      });
    },
    configurable: true,
  });
}

import {
  AttachmentFilesMissingError,
  attachmentBlobStore,
} from '../lib/attachmentBlobStore';
import {
  ATTACHMENT_UPLOAD_OPERATION_PATH,
  COMMENT_OPERATION_PATH,
} from '../lib/consoleApi';
import { deliverConsoleAction } from './consoleActionDelivery';
import { holdAttachmentFiles } from './heldAttachments';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const ITEM_URL = 'https://github.com/owner/repo/issues/1';
const SHOT_BYTES = 'shot-bytes';
const SHOT_BASE64 = Buffer.from(SHOT_BYTES).toString('base64');

const uploadedMarkdownFor = (fileName: string): string =>
  `![${fileName}](https://github.com/user-attachments/assets/uploaded-${fileName})`;

type RecordedRequest = { url: string; body: Record<string, unknown> };

const jsonResponse = (status: number, payload: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  }) as Response;

const uploadSucceeds = (body: Record<string, unknown>): Response => {
  const files = body.files as { fileName: string }[];
  return jsonResponse(200, {
    ok: true,
    results: files.map((file) => ({
      fileName: file.fileName,
      status: 'uploaded',
      markdown: uploadedMarkdownFor(file.fileName),
    })),
  });
};

const installNetwork = (
  upload: (body: Record<string, unknown>) => Promise<Response>,
): RecordedRequest[] => {
  const requests: RecordedRequest[] = [];
  global.fetch = jest.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? 'null')) as Record<
        string,
        unknown
      >;
      requests.push({ url, body });
      if (url === ATTACHMENT_UPLOAD_OPERATION_PATH) {
        return upload(body);
      }
      if (url === COMMENT_OPERATION_PATH) {
        return jsonResponse(200, { ok: true, posted: true });
      }
      throw new Error(`unexpected request to ${url}`);
    },
  ) as unknown as typeof fetch;
  return requests;
};

const makeCommentAction = (
  id: string,
  body: string,
): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: `message-${id}`,
  color: 'green',
  enqueuedAt: 1,
  itemUrl: ITEM_URL,
  projectItemId: 'item-1',
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'owner/repo',
  isPr: false,
  apiPath: COMMENT_OPERATION_PATH,
  requestBody: { pjcode: 'pj', url: ITEM_URL, body, actionId: id },
});

const storedIds: string[] = [];

// Holds one file exactly as the offline composer path does, and returns the
// held markdown that the composer puts in the draft.
const holdOffline = async (heldId: string, file: File): Promise<string> => {
  storedIds.push(heldId);
  const results = JSON.parse(
    await holdAttachmentFiles([file], attachmentBlobStore, () => heldId),
  ) as { markdown: string }[];
  const markdown = results[0]?.markdown;
  if (markdown === undefined) {
    throw new Error('held markdown was not returned');
  }
  return markdown;
};

const shotFile = (name = 'shot.png'): File =>
  new File([SHOT_BYTES], name, { type: 'image/png' });

afterEach(async () => {
  for (const heldId of storedIds.splice(0)) {
    await attachmentBlobStore.deleteAttachments(heldId);
  }
});

describe('held comment attachments are uploaded and posted on delivery (criteria 2)', () => {
  it('uploads each held file, then posts the body with uploaded markdown and no held placeholder', async () => {
    const cases = [
      {
        name: 'one held file',
        files: ['shot.png'],
        body: (held: string[]) => `Before\n${held[0]}\nAfter`,
        expectedBody: (uploaded: string[]) => `Before\n${uploaded[0]}\nAfter`,
      },
      {
        name: 'two held files, each replaced by its own uploaded markdown',
        files: ['first.png', 'second.png'],
        body: (held: string[]) => `${held[1]}\n${held[0]}`,
        expectedBody: (uploaded: string[]) => `${uploaded[1]}\n${uploaded[0]}`,
      },
    ];
    for (const [caseIndex, testCase] of cases.entries()) {
      const held: string[] = [];
      for (const [fileIndex, fileName] of testCase.files.entries()) {
        held.push(
          await holdOffline(
            `case-${caseIndex}-file-${fileIndex}`,
            shotFile(fileName),
          ),
        );
      }
      const requests = installNetwork(async (body) => uploadSucceeds(body));
      const actionId = `deliver-${caseIndex}`;

      await deliverConsoleAction(
        makeCommentAction(actionId, testCase.body(held)),
      );

      const uploadedMarkdown = testCase.files.map(uploadedMarkdownFor);
      const uploads = requests.filter(
        (request) => request.url === ATTACHMENT_UPLOAD_OPERATION_PATH,
      );
      const comments = requests.filter(
        (request) => request.url === COMMENT_OPERATION_PATH,
      );
      expect({
        case: testCase.name,
        uploadedFileNames: uploads
          .map((request) => String(request.body.fileName))
          .sort(),
        uploadedContent: uploads.map((request) => request.body.contentBase64),
        postedBody: comments.map((request) => request.body.body),
      }).toEqual({
        case: testCase.name,
        uploadedFileNames: [...testCase.files].sort(),
        uploadedContent: testCase.files.map(() => SHOT_BASE64),
        postedBody: [testCase.expectedBody(uploadedMarkdown)],
      });
      expect({
        case: testCase.name,
        requestOrder: requests.map((request) => request.url),
      }).toEqual({
        case: testCase.name,
        requestOrder: [
          ...testCase.files.map(() => ATTACHMENT_UPLOAD_OPERATION_PATH),
          COMMENT_OPERATION_PATH,
        ],
      });
      await expect(
        attachmentBlobStore.loadAttachments(`case-${caseIndex}-file-0`, 1),
      ).rejects.toBeInstanceOf(AttachmentFilesMissingError);
    }
  });
});

describe('held comment attachments stay held when delivery fails (criteria 2 error path)', () => {
  it.each([
    {
      label: 'upload server error',
      upload: async (): Promise<Response> =>
        jsonResponse(500, { ok: false, error: 'storage unavailable' }),
      expectedError: 'storage unavailable',
    },
    {
      label: 'per-file failure result',
      upload: async (body: Record<string, unknown>): Promise<Response> =>
        jsonResponse(200, {
          ok: true,
          results: [
            {
              fileName: (body.files as { fileName: string }[])[0]?.fileName,
              status: 'failed',
              error: 'file too large',
            },
          ],
        }),
      expectedError: 'file too large',
    },
    {
      label: 'network failure during upload',
      upload: async (): Promise<Response> => {
        throw new TypeError('Failed to fetch');
      },
      expectedError: 'Failed to fetch',
    },
  ])(
    'does not post the comment and keeps the held file when the $label',
    async ({ upload, expectedError }) => {
      const markdown = await holdOffline('failing-held-1', shotFile());
      const requests = installNetwork(upload);

      await expect(
        deliverConsoleAction(
          makeCommentAction('failing-1', `note\n${markdown}`),
        ),
      ).rejects.toThrow(expectedError);

      expect(
        requests.some((request) => request.url === COMMENT_OPERATION_PATH),
      ).toBe(false);
      const [stillHeld] = await attachmentBlobStore.loadAttachments(
        'failing-held-1',
        1,
      );
      expect(stillHeld?.name).toBe('shot.png');
      expect(stillHeld?.size).toBe(SHOT_BYTES.length);
    },
  );
});

describe('an image attached offline is posted as uploaded markdown (criteria 3)', () => {
  it('posts the uploaded image markdown, never a placeholder, when the connection returns before submit', async () => {
    // Offline: the composer holds the file and puts the held markdown in the draft.
    const heldMarkdown = await holdOffline('offline-held-1', shotFile());
    // The composer submits the trimmed draft; the connection has returned.
    const submittedBody = `${heldMarkdown}\n`.trim();
    const requests = installNetwork(async (body) => uploadSucceeds(body));

    await deliverConsoleAction(makeCommentAction('offline-1', submittedBody));

    const posted = requests.find(
      (request) => request.url === COMMENT_OPERATION_PATH,
    );
    expect(posted?.body.body).toBe(uploadedMarkdownFor('shot.png'));
    expect(String(posted?.body.body)).not.toMatch(
      /held-attachment|!\[uploading|!\[held upload/,
    );
  });
});
