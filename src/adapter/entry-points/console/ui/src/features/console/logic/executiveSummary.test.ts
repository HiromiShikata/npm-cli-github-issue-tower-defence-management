import {
  extractExecutiveSummary,
  extractLastCommentDisplayText,
} from './executiveSummary';
import type { ConsoleComment } from './types';

const makeComment = (body: string): ConsoleComment => ({
  id: 1,
  author: 'bot',
  body,
  createdAt: '2026-08-31T00:00:00.000Z',
});

const AGENT_COMMENT = `From: :robot: tdpm-workflow-improver (claude-sonnet-4-6)
\`\`\`json
{ }
\`\`\`
## Loaded skills
general-development-policy, markdown-writing-rules

## PR URL
https://github.com/HiromiShikata/npm-cli/pull/123

## セルフチェック
- 🟢 このソースコードが本番環境に反映されることで本番環境を破壊する可能性がある

## エグゼクティブサマリ / Executive Summary
タスクのゴール: Awaiting Owner 一覧にボタンと要約を表示する
実施内容: ConsoleItemList と ConsoleItemSummary を拡張した
残りの作業と判断: レビュー待ち
From: :robot: tdpm-workflow-improver (claude-sonnet-4-6)`;

describe('extractExecutiveSummary', () => {
  it('returns null when the comment has no executive summary heading', () => {
    expect(
      extractExecutiveSummary('Some comment without a summary.'),
    ).toBeNull();
  });

  it('extracts content between the heading and the From line', () => {
    const result = extractExecutiveSummary(AGENT_COMMENT);
    expect(result).toBe(
      'タスクのゴール: Awaiting Owner 一覧にボタンと要約を表示する\n実施内容: ConsoleItemList と ConsoleItemSummary を拡張した\n残りの作業と判断: レビュー待ち',
    );
  });

  it('returns null when the summary section exists but its body is empty', () => {
    const body = `## エグゼクティブサマリ / Executive Summary\nFrom: :robot: agent (model)`;
    expect(extractExecutiveSummary(body)).toBeNull();
  });

  it('handles the heading without the English subtitle', () => {
    const body = `## エグゼクティブサマリ\nタスクのゴール: some goal\nFrom: :robot: agent (model)`;
    const result = extractExecutiveSummary(body);
    expect(result).toBe('タスクのゴール: some goal');
  });

  it('returns content to end of body when From line is absent', () => {
    const body = `## エグゼクティブサマリ / Executive Summary\nタスクのゴール: partial summary`;
    expect(extractExecutiveSummary(body)).toBe(
      'タスクのゴール: partial summary',
    );
  });

  it('stops at the next ## heading when executive summary appears at top of comment (new format)', () => {
    const body = `From: :robot: agent (model)\n## エグゼクティブサマリ / Executive Summary\nタスクのゴール: fix the extraction bug\n残りの作業と判断: nothing remains\n## Loaded skills\nskill1, skill2\n## Other section\nother content`;
    const result = extractExecutiveSummary(body);
    expect(result).toBe(
      'タスクのゴール: fix the extraction bug\n残りの作業と判断: nothing remains',
    );
  });

  it('stops at From line when both From line and ## heading are present and From comes first', () => {
    const body = `## エグゼクティブサマリ / Executive Summary\nタスクのゴール: goal\nFrom: :robot: agent (model)\n## Other section\nother content`;
    const result = extractExecutiveSummary(body);
    expect(result).toBe('タスクのゴール: goal');
  });

  it('stops at ## heading when both From line and ## heading are present and ## comes first', () => {
    const body = `## エグゼクティブサマリ / Executive Summary\nタスクのゴール: goal\n## Loaded skills\nskill1\nFrom: :robot: agent (model)`;
    const result = extractExecutiveSummary(body);
    expect(result).toBe('タスクのゴール: goal');
  });

  it('detects English-only ## Executive Summary heading', () => {
    const body = `## Executive Summary\nTask goal: fix the detection bug\nFrom: :robot: agent (model)`;
    const result = extractExecutiveSummary(body);
    expect(result).toBe('Task goal: fix the detection bug');
  });

  it('returns null when English-only Executive Summary section exists but body is empty', () => {
    const body = `## Executive Summary\nFrom: :robot: agent (model)`;
    expect(extractExecutiveSummary(body)).toBeNull();
  });

  it('stops at the next ## heading when English-only ## Executive Summary heading is used', () => {
    const body = `## Executive Summary\nTask goal: fix the detection bug\n## Loaded skills\nskill1, skill2`;
    const result = extractExecutiveSummary(body);
    expect(result).toBe('Task goal: fix the detection bug');
  });
});

describe('extractLastCommentDisplayText', () => {
  it('returns null for an empty comments array', () => {
    expect(extractLastCommentDisplayText([])).toBeNull();
  });

  it('extracts only the executive summary when the last comment has one', () => {
    const comments: ConsoleComment[] = [
      makeComment('First comment, no summary.'),
      makeComment(AGENT_COMMENT),
    ];
    const result = extractLastCommentDisplayText(comments);
    expect(result).toContain('タスクのゴール:');
    expect(result).not.toContain('Loaded skills');
  });

  it('returns the full body of the last comment when it has no executive summary', () => {
    const followUp = 'A follow-up comment without a summary.';
    const comments: ConsoleComment[] = [
      makeComment(AGENT_COMMENT),
      makeComment(followUp),
    ];
    const result = extractLastCommentDisplayText(comments);
    expect(result).toBe(followUp);
  });

  it.each([
    {
      name: 'agent summary followed by elapsed-only',
      comments: [
        AGENT_COMMENT,
        '[Elapsed time] 3m 12s — 「Close」を押しました',
      ],
      expected:
        'タスクのゴール: Awaiting Owner 一覧にボタンと要約を表示する\n実施内容: ConsoleItemList と ConsoleItemSummary を拡張した\n残りの作業と判断: レビュー待ち',
    },
    {
      name: 'elapsed-only only',
      comments: ['[Elapsed time] 3m 12s — 「Close」を押しました'],
      expected: null,
    },
    {
      name: 'whitespace-only last',
      comments: [AGENT_COMMENT, '   '],
      expected: null,
    },
  ])('handles $name', ({ comments, expected }) => {
    expect(extractLastCommentDisplayText(comments.map(makeComment))).toBe(
      expected,
    );
  });

  it('keeps showing the whole trimmed body when a headingless comment has no 種別 line', () => {
    const body = `From: :robot: agent (model)\n\nSome plain paragraph.\n- item one\n- item two\n`;
    expect(extractLastCommentDisplayText([makeComment(body)])).toBe(
      body.trim(),
    );
  });

  it('returns null when the last comment body is empty', () => {
    const comments: ConsoleComment[] = [
      makeComment(AGENT_COMMENT),
      makeComment('   '),
    ];
    expect(extractLastCommentDisplayText(comments)).toBeNull();
  });

  it('returns the executive summary of the last comment even when earlier comments had one', () => {
    const olderComment = `## エグゼクティブサマリ / Executive Summary\nタスクのゴール: old goal\nFrom: :robot: agent (model)`;
    const newerComment = `## エグゼクティブサマリ / Executive Summary\nタスクのゴール: new goal\nFrom: :robot: agent (model)`;
    const comments: ConsoleComment[] = [
      makeComment(olderComment),
      makeComment(newerComment),
    ];
    const result = extractLastCommentDisplayText(comments);
    expect(result).toBe('タスクのゴール: new goal');
  });
});
