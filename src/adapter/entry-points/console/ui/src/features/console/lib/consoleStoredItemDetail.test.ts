import { consoleItemDetailPayloadKey } from '../../../../../consoleItemDetailWriter';
import {
  CONSOLE_STORED_ENDPOINTS,
  consoleStoredPayloadKey,
  readStoredItemDetailValues,
} from './consoleStoredItemDetail';

const ITEM_URL = 'https://github.com/o/r/issues/1';
const PR_URL = 'https://github.com/o/r/pull/9';

describe('readStoredItemDetailValues', () => {
  it('reads the body, comments, state, and cross-references the writer stored', () => {
    const detail = {
      payloads: {
        [consoleStoredPayloadKey(CONSOLE_STORED_ENDPOINTS.itemBody, ITEM_URL)]:
          {
            body: 'hello',
          },
        [consoleStoredPayloadKey(CONSOLE_STORED_ENDPOINTS.comments, ITEM_URL)]:
          {
            comments: [],
          },
        [consoleStoredPayloadKey(
          CONSOLE_STORED_ENDPOINTS.issueTitle,
          ITEM_URL,
        )]: { title: 'Title', state: 'OPEN' },
        [consoleStoredPayloadKey(
          CONSOLE_STORED_ENDPOINTS.crossReferences,
          ITEM_URL,
        )]: { crossReferences: [] },
      },
    };

    const values = readStoredItemDetailValues(detail, ITEM_URL);

    expect(values.body).toBe('hello');
    expect(values.comments).toEqual([]);
    expect(values.state).toBeDefined();
    expect(values.crossReferences).toEqual([]);
  });

  it('leaves a value undefined when its payload is not stored', () => {
    const values = readStoredItemDetailValues({ payloads: {} }, ITEM_URL);

    expect(values.body).toBeUndefined();
    expect(values.comments).toBeUndefined();
    expect(values.files).toBeUndefined();
    expect(values.relatedPullRequests).toBeUndefined();
  });

  it('reads the files and commits of each related pull request', () => {
    const detail = {
      payloads: {
        [consoleStoredPayloadKey(
          CONSOLE_STORED_ENDPOINTS.relatedPrs,
          ITEM_URL,
        )]: { relatedPullRequests: [{ url: PR_URL }] },
        [consoleStoredPayloadKey(CONSOLE_STORED_ENDPOINTS.prFiles, PR_URL)]: {
          files: [],
        },
        [consoleStoredPayloadKey(CONSOLE_STORED_ENDPOINTS.prCommits, PR_URL)]: {
          commits: [],
        },
      },
    };

    const values = readStoredItemDetailValues(detail, ITEM_URL);

    expect(values.relatedFilesByUrl.has(PR_URL)).toBe(true);
    expect(values.relatedCommitsByUrl.has(PR_URL)).toBe(true);
  });

  it('uses the same payload key as the server writer for urls with reserved characters', () => {
    const url = 'https://github.com/o/r/issues/1?x=a&y=b c';

    expect(consoleStoredPayloadKey('/api/comments', url)).toBe(
      consoleItemDetailPayloadKey('/api/comments', url),
    );
  });
});
