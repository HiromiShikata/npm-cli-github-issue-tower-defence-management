import { describe, expect, it } from 'vitest';
import { createReviewDraft } from './useProjectItemDetailScreen';

const sha = 'a'.repeat(40);

describe('createReviewDraft', () => {
  it('carries the displayed head SHA for approved & merged', () => {
    const draft = createReviewDraft(
      { type: 'SubmitPullRequestReview', action: 'approved & merged' },
      'item',
      sha,
    );
    expect(draft.kind).toBe('Review');
    expect(draft.value).toEqual({
      reviewAction: 'approveAndMerge',
      commentBody: 'approved & merged',
      displayedHeadSha: sha,
    });
  });

  it('omits the SHA when the detail has no head commit to display', () => {
    const draft = createReviewDraft(
      { type: 'SubmitPullRequestReview', action: 'approved & merged' },
      'item',
      undefined,
    );
    expect(draft.value).toEqual({
      reviewAction: 'approveAndMerge',
      commentBody: 'approved & merged',
    });
  });

  it('never carries a SHA for request changes', () => {
    const draft = createReviewDraft(
      { type: 'SubmitPullRequestReview', action: 'unnecessary' },
      'item',
      sha,
    );
    expect(draft.value).toEqual({
      reviewAction: 'requestChanges',
      commentBody: 'unnecessary',
    });
  });
});
