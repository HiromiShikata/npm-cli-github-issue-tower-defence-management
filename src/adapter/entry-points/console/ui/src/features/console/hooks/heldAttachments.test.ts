import { ConsoleNetworkError } from '../lib/consoleApi';
import {
  discardHeldAttachments,
  type HeldAttachmentStore,
  heldAttachmentIdsIn,
  heldAttachmentMarkdown,
  holdAttachmentFiles,
  requestBodyHasHeldAttachments,
  uploadHeldAttachmentsInRequestBody,
  uploadHeldAttachmentsInText,
  uploadOrHoldAttachments,
} from './heldAttachments';

const createFakeStore = (): HeldAttachmentStore & {
  stored: Map<string, File[]>;
} => {
  const stored = new Map<string, File[]>();
  return {
    stored,
    putAttachments: jest.fn(async (actionId: string, files: File[]) => {
      stored.set(actionId, files);
    }),
    loadAttachments: jest.fn(async (actionId: string, count: number) => {
      const files = stored.get(actionId);
      if (files === undefined || files.length < count) {
        throw new Error(`no attachments for ${actionId}`);
      }
      return files.slice(0, count);
    }),
    deleteAttachments: jest.fn(async (actionId: string) => {
      stored.delete(actionId);
    }),
  };
};

const uploadedMarkdown = (file: File): string =>
  `![${file.name}](https://github.com/user-attachments/assets/${file.name})`;

describe('heldAttachmentMarkdown', () => {
  it.each([
    ['a.png', 'h-1', '![held upload a.png](held-attachment:h-1)'],
    [
      'Screenshot 1.png',
      'b2-c3',
      '![held upload Screenshot 1.png](held-attachment:b2-c3)',
    ],
  ])('builds the held placeholder for %s', (fileName, heldId, expected) => {
    expect(heldAttachmentMarkdown(fileName, heldId)).toBe(expected);
  });
});

describe('heldAttachmentIdsIn', () => {
  it.each([
    ['no placeholder here', []],
    ['![uploading a.png]()', []],
    ['![held upload a.png](held-attachment:h-1)', ['h-1']],
    [
      '![held upload a.png](held-attachment:h-1)\n![held upload b.png](held-attachment:h-2)',
      ['h-1', 'h-2'],
    ],
    [
      '![held upload a.png](held-attachment:h-1)\n![held upload a.png](held-attachment:h-1)',
      ['h-1'],
    ],
  ])('extracts the held ids of %j', (text, expected) => {
    expect(heldAttachmentIdsIn(text)).toEqual(expected);
  });
});

describe('holdAttachmentFiles', () => {
  it('stores each file under its own id and returns held results', async () => {
    const store = createFakeStore();
    const first = new File(['1'], 'first.png', { type: 'image/png' });
    const second = new File(['2'], 'second.png', { type: 'image/png' });
    const ids = ['id-1', 'id-2'];
    const result = await holdAttachmentFiles(
      [first, second],
      store,
      () => ids.shift() ?? 'unexpected',
    );
    expect(store.stored.get('id-1')).toEqual([first]);
    expect(store.stored.get('id-2')).toEqual([second]);
    expect(JSON.parse(result)).toEqual([
      {
        fileName: 'first.png',
        status: 'held',
        markdown: '![held upload first.png](held-attachment:id-1)',
      },
      {
        fileName: 'second.png',
        status: 'held',
        markdown: '![held upload second.png](held-attachment:id-2)',
      },
    ]);
  });
});

describe('uploadOrHoldAttachments', () => {
  const file = new File(['x'], 'a.png', { type: 'image/png' });

  it.each([
    {
      name: 'uploads when online and the upload succeeds',
      online: true,
      uploadError: null,
      expected: 'uploaded',
    },
    {
      name: 'holds without uploading when offline',
      online: false,
      uploadError: null,
      expected: 'held',
    },
    {
      name: 'holds when online but the request fails at the network layer',
      online: true,
      uploadError: new TypeError('Failed to fetch'),
      expected: 'held',
    },
    {
      name: 'holds when the request reports a console network error',
      online: true,
      uploadError: new ConsoleNetworkError('network down'),
      expected: 'held',
    },
    {
      name: 'rethrows a server error without holding the file',
      online: true,
      uploadError: new Error('upload rejected by server'),
      expected: 'throws',
    },
  ])('$name', async ({ online, uploadError, expected }) => {
    const store = createFakeStore();
    const uploadFiles = jest.fn(async () => {
      if (uploadError !== null) throw uploadError;
      return JSON.stringify([
        {
          fileName: 'a.png',
          status: 'uploaded',
          markdown: uploadedMarkdown(file),
        },
      ]);
    });
    const attempt = uploadOrHoldAttachments({
      files: file,
      online,
      uploadFiles,
      store,
      createId: () => 'held-1',
    });
    if (expected === 'throws') {
      await expect(attempt).rejects.toThrow(uploadError as Error);
      expect(store.putAttachments).not.toHaveBeenCalled();
      return;
    }
    const result = await attempt;
    if (expected === 'uploaded') {
      expect(result).toContain('https://github.com/user-attachments/assets/');
      expect(store.putAttachments).not.toHaveBeenCalled();
      return;
    }
    expect(JSON.parse(result)).toEqual([
      {
        fileName: 'a.png',
        status: 'held',
        markdown: '![held upload a.png](held-attachment:held-1)',
      },
    ]);
    expect(store.stored.get('held-1')).toEqual([file]);
    expect(uploadFiles).toHaveBeenCalledTimes(online ? 1 : 0);
  });
});

describe('uploadHeldAttachmentsInText filename escaping', () => {
  it('replaces a held attachment placeholder when its filename contains a newline', async () => {
    const file = new File(['x'], 'before\nafter.png', { type: 'image/png' });
    const store: HeldAttachmentStore = {
      putAttachments: jest.fn(),
      loadAttachments: jest.fn(async () => [file]),
      deleteAttachments: jest.fn(),
    };
    const result = await uploadHeldAttachmentsInText({
      text: '![held upload before\nafter.png](held-attachment:id-1)',
      store,
      uploadFile: jest.fn(
        async () => '![before-after.png](https://example.test/file)',
      ),
    });
    expect(result.text).toBe('![before-after.png](https://example.test/file)');
  });
});

describe('uploadHeldAttachmentsInText', () => {
  it('passes each held marker to the upload callback as its upload key', async () => {
    const store = createFakeStore();
    const file = new File(['1'], 'first.png', { type: 'image/png' });
    store.stored.set('held-key', [file]);
    const uploadFile = jest.fn(async () => uploadedMarkdown(file));

    await uploadHeldAttachmentsInText({
      text: heldAttachmentMarkdown(file.name, 'held-key'),
      store,
      uploadFile,
    });

    expect(uploadFile).toHaveBeenCalledWith(file, 'held-key');
  });

  it('replaces every held placeholder with the uploaded markdown in order', async () => {
    const store = createFakeStore();
    const first = new File(['1'], 'first.png', { type: 'image/png' });
    const second = new File(['2'], 'second.png', { type: 'image/png' });
    store.stored.set('h-1', [first]);
    store.stored.set('h-2', [second]);
    const uploadFile = jest.fn(async (file: File) => uploadedMarkdown(file));
    const text =
      'before\n![held upload first.png](held-attachment:h-1)\nmiddle\n![held upload second.png](held-attachment:h-2)';
    const result = await uploadHeldAttachmentsInText({
      text,
      store,
      uploadFile,
    });
    expect(result.heldIds).toEqual(['h-1', 'h-2']);
    expect(result.text).toBe(
      `before\n${uploadedMarkdown(first)}\nmiddle\n${uploadedMarkdown(second)}`,
    );
    expect(result.text).not.toContain('held-attachment:');
    expect(uploadFile).toHaveBeenCalledTimes(2);
  });

  it('replaces a placeholder whose file name contains brackets', async () => {
    const store = createFakeStore();
    const file = new File(['1'], 'shot [1].png', { type: 'image/png' });
    store.stored.set('h-1', [file]);
    const result = await uploadHeldAttachmentsInText({
      text: heldAttachmentMarkdown('shot [1].png', 'h-1'),
      store,
      uploadFile: async (target) => uploadedMarkdown(target),
    });
    expect(result.text).toBe(uploadedMarkdown(file));
  });

  it('replaces only the exact held id when the id contains regex-special characters', async () => {
    const store = createFakeStore();
    const exactFile = new File(['1'], 'shot.png', { type: 'image/png' });
    const similarFile = new File(['2'], 'other.png', { type: 'image/png' });
    store.stored.set('a.b', [exactFile]);
    store.stored.set('aXb', [similarFile]);
    const exactPlaceholder = heldAttachmentMarkdown('shot.png', 'a.b');
    const similarPlaceholder = heldAttachmentMarkdown('other.png', 'aXb');
    const result = await uploadHeldAttachmentsInText({
      text: `${exactPlaceholder}\n${similarPlaceholder}`,
      store,
      uploadFile: async (target) => uploadedMarkdown(target),
    });
    expect(result.text).toBe(
      `${uploadedMarkdown(exactFile)}\n${uploadedMarkdown(similarFile)}`,
    );
  });

  it('replaces every repeated placeholder of the same held file', async () => {
    const store = createFakeStore();
    const file = new File(['1'], 'shot.png', { type: 'image/png' });
    store.stored.set('h-1', [file]);
    const placeholder = heldAttachmentMarkdown('shot.png', 'h-1');
    const result = await uploadHeldAttachmentsInText({
      text: `${placeholder}\n${placeholder}`,
      store,
      uploadFile: async (target) => uploadedMarkdown(target),
    });
    expect(result.text).toBe(
      `${uploadedMarkdown(file)}\n${uploadedMarkdown(file)}`,
    );
  });

  it('replaces a held placeholder regardless of edited multiline alt text', async () => {
    const store = createFakeStore();
    const file = new File(['1'], 'shot.png', { type: 'image/png' });
    store.stored.set('h-1', [file]);
    const result = await uploadHeldAttachmentsInText({
      text: 'before ![my cat\nwith a new name](held-attachment:h-1) after',
      store,
      uploadFile: async (target) => uploadedMarkdown(target),
    });

    expect(result.text).toBe(`before ${uploadedMarkdown(file)} after`);
    expect(result.text).not.toContain('held-attachment:h-1');
  });

  it('does not replace across a neighbouring placeholder on the same line', async () => {
    const store = createFakeStore();
    const first = new File(['1'], 'a.png', { type: 'image/png' });
    const second = new File(['2'], 'b.png', { type: 'image/png' });
    store.stored.set('h-1', [first]);
    store.stored.set('h-2', [second]);
    const placeholderOne = heldAttachmentMarkdown('a.png', 'h-1');
    const placeholderTwo = heldAttachmentMarkdown('b.png', 'h-2');
    const result = await uploadHeldAttachmentsInText({
      text: `${placeholderOne} and ${placeholderTwo} and ${placeholderOne}`,
      store,
      uploadFile: async (target) => uploadedMarkdown(target),
    });
    expect(result.text).toBe(
      `${uploadedMarkdown(first)} and ${uploadedMarkdown(second)} and ${uploadedMarkdown(first)}`,
    );
  });

  it('keeps the held files when an upload fails', async () => {
    const store = createFakeStore();
    const file = new File(['1'], 'first.png', { type: 'image/png' });
    store.stored.set('h-1', [file]);
    await expect(
      uploadHeldAttachmentsInText({
        text: '![held upload first.png](held-attachment:h-1)',
        store,
        uploadFile: async () => {
          throw new Error('upload rejected by server');
        },
      }),
    ).rejects.toThrow('upload rejected by server');
    expect(store.deleteAttachments).not.toHaveBeenCalled();
    expect(store.stored.get('h-1')).toEqual([file]);
  });

  it('leaves text without held placeholders untouched', async () => {
    const store = createFakeStore();
    const uploadFile = jest.fn(async () => 'unused');
    await expect(
      uploadHeldAttachmentsInText({
        text: 'plain comment ![uploading a.png]()',
        store,
        uploadFile,
      }),
    ).resolves.toEqual({
      text: 'plain comment ![uploading a.png]()',
      heldIds: [],
    });
    expect(uploadFile).not.toHaveBeenCalled();
  });
});

describe('uploadHeldAttachmentsInRequestBody', () => {
  it('resolves every string field that holds placeholders and keeps other fields', async () => {
    const store = createFakeStore();
    const file = new File(['1'], 'a.png', { type: 'image/png' });
    store.stored.set('h-1', [file]);
    const uploadFile = jest.fn(async (target: File) =>
      uploadedMarkdown(target),
    );
    const result = await uploadHeldAttachmentsInRequestBody({
      requestBody: {
        pjcode: 'pj',
        body: '![held upload a.png](held-attachment:h-1)',
        commentBody: '![held upload a.png](held-attachment:h-1)',
        openedToActionMs: 12,
      },
      store,
      uploadFile,
    });
    expect(result.heldIds).toEqual(['h-1', 'h-1']);
    expect(result.requestBody).toEqual({
      pjcode: 'pj',
      body: uploadedMarkdown(file),
      commentBody: uploadedMarkdown(file),
      openedToActionMs: 12,
    });
  });
});

describe('discardHeldAttachments', () => {
  it('deletes the stored files of every given id', async () => {
    const store = createFakeStore();
    await discardHeldAttachments(['h-1', 'h-2'], store);
    expect(store.deleteAttachments).toHaveBeenCalledTimes(2);
    expect(store.deleteAttachments).toHaveBeenCalledWith('h-1');
    expect(store.deleteAttachments).toHaveBeenCalledWith('h-2');
  });

  it('reports a failed deletion as a warning without failing the caller', async () => {
    const store = createFakeStore();
    const failure = new Error('delete failed');
    store.deleteAttachments = jest.fn(async () => {
      throw failure;
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      discardHeldAttachments(['h-1'], store),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      'Failed to delete a held attachment after posting:',
      failure,
    );
    warn.mockRestore();
  });
});

describe('requestBodyHasHeldAttachments', () => {
  it.each([
    [{ pjcode: 'pj', body: 'plain text' }, false],
    [{ pjcode: 'pj', body: '![uploading a.png]()' }, false],
    [{ pjcode: 'pj', openedToActionMs: 12 }, false],
    [
      {
        pjcode: 'pj',
        commentBody: '![held upload a.png](held-attachment:h-1)',
      },
      true,
    ],
  ])('detects held placeholders in %j', (requestBody, expected) => {
    expect(requestBodyHasHeldAttachments(requestBody)).toBe(expected);
  });
});
