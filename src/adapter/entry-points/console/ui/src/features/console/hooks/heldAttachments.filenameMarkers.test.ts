import {
  heldAttachmentMarkdown,
  uploadHeldAttachmentsInText,
} from './heldAttachments';

describe('held attachment markdown replacement', () => {
  it('replaces a complete held marker when the file name contains an image opener', async () => {
    const file = new File(['binary'], '![diagram].png', { type: 'image/png' });
    const store = {
      loadAttachments: jest.fn().mockResolvedValue([file]),
      putAttachments: jest.fn(),
      deleteAttachments: jest.fn(),
    };
    const result = await uploadHeldAttachmentsInText({
      text: heldAttachmentMarkdown(file.name, 'held-1'),
      store,
      uploadFile: jest
        .fn()
        .mockResolvedValue('![uploaded](https://example.test/uploaded.png)'),
    });
    expect(result.text).toBe('![uploaded](https://example.test/uploaded.png)');
  });
});
