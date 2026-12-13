import { act, renderHook } from '@testing-library/react';
import { consoleListItemsFixture } from '../testing/fixtures';
import { useConsoleOperations } from './useConsoleOperations';

const issueItem = consoleListItemsFixture[2];

describe('useConsoleOperations uploadAttachment request shape', () => {
  it('sends one file in the batch request shape', async () => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        results: [
          {
            fileName: 'shot.png',
            status: 'uploaded',
            markdown:
              '![shot.png](https://github.com/user-attachments/assets/1)',
          },
        ],
      }),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const file = new File(['image'], 'shot.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => new TextEncoder().encode('image').buffer,
    });
    const { result } = renderHook(() => useConsoleOperations('acme'));

    await act(async () => {
      await result.current.uploadAttachment(issueItem, file);
    });

    const fetchCall = fetchMock.mock.calls.at(0) as unknown as
      [unknown, { body: string }] | undefined;
    if (fetchCall === undefined) throw new Error('No fetch call captured');
    const request = JSON.parse(fetchCall[1].body);
    expect(request.files).toHaveLength(1);
    expect(request.files[0]).toEqual(
      expect.objectContaining({ fileName: 'shot.png' }),
    );
    expect(request).not.toHaveProperty('fileName');
  });
});
