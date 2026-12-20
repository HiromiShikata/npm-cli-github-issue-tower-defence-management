import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  readRelatedPullRequestBuildState,
  writeRelatedPullRequestBuildState,
} from './relatedPullRequestBuildStateFile';
import type { RelatedPullRequestBuildState } from './warmConsoleRelatedOpenPullRequests';

const validState: RelatedPullRequestBuildState = {
  searchedAt: '2026-12-20T12:00:00.000Z',
  lastFullLookupAt: '2026-12-20T11:00:00.000Z',
  pendingIssueUrls: ['https://github.com/o/r/issues/1'],
};

describe('relatedPullRequestBuildStateFile', () => {
  let temporaryDirectory: string;

  beforeEach(() => {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tdpm-state-'));
  });

  afterEach(() => {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  it.each([
    ['missing file', 'missing.json'],
    ['unparsable JSON', 'invalid.json'],
  ])('returns null for a %s', (name, fileName) => {
    const filePath = path.join(temporaryDirectory, fileName);
    if (name === 'unparsable JSON') fs.writeFileSync(filePath, '{');
    expect(readRelatedPullRequestBuildState(filePath)).toBeNull();
  });

  it.each([
    ['an array', []],
    ['a state with a missing timestamp', { ...validState, searchedAt: null }],
    [
      'a state with an invalid timestamp',
      { ...validState, lastFullLookupAt: 'never' },
    ],
    [
      'a state with a non-string pending URL',
      { ...validState, pendingIssueUrls: [1] },
    ],
  ])('returns null for %s', (_name, value) => {
    const filePath = path.join(temporaryDirectory, 'wrong-shape.json');
    fs.writeFileSync(filePath, JSON.stringify(value));
    expect(readRelatedPullRequestBuildState(filePath)).toBeNull();
  });

  it('writes nested directories and reads the exact state back', () => {
    const filePath = path.join(temporaryDirectory, 'nested', 'state.json');
    writeRelatedPullRequestBuildState(filePath, validState);
    expect(readRelatedPullRequestBuildState(filePath)).toEqual(validState);
  });
});
