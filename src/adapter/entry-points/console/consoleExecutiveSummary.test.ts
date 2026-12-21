import { RATE_LIMIT_SESSION_END_MESSAGE } from '../../../domain/usecases/autoStatusCheckComments';
import { ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX } from '../../../domain/usecases/CreateEstimationIssueUseCase';
import {
  BULK_OWNER_OK_APPROVAL_COMMENT_HEAD,
  DEPENDED_ISSUE_URLS_COMMENT_HEAD,
  REACTIVATION_TRIGGER_COMMENT_HEAD,
} from '../../../domain/usecases/dependencyNotificationCommentHeads';
import {
  extractExecutiveSummary,
  extractLastCommentDisplayText,
  summarizeLastCommentBodies,
} from './consoleExecutiveSummary';

type ConsoleComment = {
  id: number;
  author: string;
  body: string;
  createdAt: string;
};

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

describe('extractExecutiveSummary for headingless comments and summary list blocks', () => {
  it.each([
    {
      name: 'Japanese 種別 list ends before an unindented Report time line',
      body: `From: :robot: agent (model)\n\n種別: 判断依頼 1 件\n- ゴール: サンプルのゴール\n- 判断 1: サンプルの判断\n  - 42% ｜ \`案A\`: 説明\n\nReport time: 2026-11-29T00:00:00Z\n\n## Loaded skills\nskill1`,
      expected:
        '種別: 判断依頼 1 件\n- ゴール: サンプルのゴール\n- 判断 1: サンプルの判断\n  - 42% ｜ `案A`: 説明',
    },
    {
      name: 'indented markdown table after a blank line stays in the list block',
      body: `From: :robot: agent (model)\n\n種別: 完了報告\n- 結論: 完了\n- 判断 1: 表\n\n  | a | b |\n  | - | - |\n  | 1 | 2 |\n- 残作業: なし\n\n## 次のアクション\nnone`,
      expected:
        '種別: 完了報告\n- 結論: 完了\n- 判断 1: 表\n\n  | a | b |\n  | - | - |\n  | 1 | 2 |\n- 残作業: なし',
    },
    {
      name: 'English Kind list ends before a fenced JSON block',
      body: `From: :robot: agent (model)\n\nKind: Completion report\n- Goal: sample goal\n- Remaining work: none\n\`\`\`json\n{}\n\`\`\``,
      expected:
        'Kind: Completion report\n- Goal: sample goal\n- Remaining work: none',
    },
    {
      name: 'list block ends at an unindented paragraph line',
      body: `From: :robot: agent (model)\n種別: 進捗報告\n- ゴール: g\nunindented paragraph\n- 残作業: なし`,
      expected: '種別: 進捗報告\n- ゴール: g',
    },
    {
      name: 'heading present and 種別 first: summary ends before a Report time line',
      body: `From: :robot: agent (model)\n## エグゼクティブサマリ / Executive Summary\n種別: 完了報告\n- ゴール: g\n- 残作業: なし\nReport time: 2026-11-29T00:00:00Z\n## Loaded skills\nskill1`,
      expected: '種別: 完了報告\n- ゴール: g\n- 残作業: なし',
    },
    {
      name: 'heading present and 種別 first with English Kind: summary ends at the list block',
      body: `## Executive Summary\nKind: Progress report\n- Goal: g\n- Remaining work: none\nReport time: 2026-11-29T00:00:00Z`,
      expected: 'Kind: Progress report\n- Goal: g\n- Remaining work: none',
    },
    {
      name: 'headingless body without a From line is not treated as a summary',
      body: `種別: 完了報告\n- ゴール: g`,
      expected: null,
    },
    {
      name: 'headingless body whose first non-blank line after From is not 種別 is not treated as a summary',
      body: `From: :robot: agent (model)\n\nSome paragraph first.\n種別: 完了報告\n- ゴール: g`,
      expected: null,
    },
    {
      name: 'headingless body with From and 種別 but no list items is trimmed to the 種別 line only',
      body: `From: :robot: agent (model)\n種別: 完了報告\n\nReport time: 2026-11-29T00:00:00Z`,
      expected: '種別: 完了報告',
    },
  ])('$name', ({ body, expected }) => {
    expect(extractExecutiveSummary(body)).toBe(expected);
  });
});

const ANSWER_SECTION_LINES = [
  '## オーナーの質問への回答',
  '',
  '- Answer line one.',
  '  - sub bullet',
  '- Answer line two',
  '',
  '| column | value |',
  '|---|---|',
  '| a | b |',
  '',
  '### Sub heading',
  'See https://example.com/sample',
  '',
];

const SUMMARY_LIST_LINES = [
  '種別: 調査報告',
  '',
  '- ゴール: sample goal',
  '- 結論: sample conclusion',
  '- 残作業:',
  '  - なし',
];

const REPORT_TAIL_LINES = [
  '',
  'Report time: 2026-01-01T00:00:00Z',
  '',
  '## 詳細',
  'other detail',
];

const joinLines = (lines: string[]): string => lines.join('\n');

describe('extractLastCommentDisplayText with an owner answer section', () => {
  it.each([
    {
      name: 'answer section before 種別 line shows the answer and the summary list only',
      body: joinLines([
        'From: :robot: sample-agent (sample-model)',
        '',
        ...ANSWER_SECTION_LINES,
        ...SUMMARY_LIST_LINES,
        ...REPORT_TAIL_LINES,
      ]),
      expected: joinLines([
        ...ANSWER_SECTION_LINES.slice(0, -1),
        '',
        ...SUMMARY_LIST_LINES,
      ]),
    },
    {
      name: 'answer section before a 種別 line in English form (Kind:)',
      body: joinLines([
        'From: :robot: sample-agent (sample-model)',
        '## オーナーの質問への回答',
        'Answer in one line.',
        '',
        'Kind: Investigation report',
        '',
        '- Goal: sample goal',
        'Report time: 2026-01-01T00:00:00Z',
      ]),
      expected: joinLines([
        '## オーナーの質問への回答',
        'Answer in one line.',
        '',
        'Kind: Investigation report',
        '',
        '- Goal: sample goal',
      ]),
    },
    {
      name: 'summary under the executive summary heading after the answer section',
      body: joinLines([
        'From: :robot: sample-agent (sample-model)',
        '',
        ...ANSWER_SECTION_LINES,
        '## エグゼクティブサマリ / Executive Summary',
        '種別: 進捗報告',
        '- ゴール: sample goal',
        '- 残作業:',
        '## 詳細',
        'other detail',
      ]),
      expected: joinLines([
        ...ANSWER_SECTION_LINES.slice(0, -1),
        '',
        '種別: 進捗報告',
        '- ゴール: sample goal',
        '- 残作業:',
      ]),
    },
    {
      name: 'other sections between From and 種別 are not shown, the answer is shown',
      body: joinLines([
        'From: :robot: sample-agent (sample-model)',
        '## Loaded skills',
        'sample-skill',
        '',
        '## 判断材料',
        'material lines',
        '',
        ...ANSWER_SECTION_LINES,
        ...SUMMARY_LIST_LINES,
        ...REPORT_TAIL_LINES,
      ]),
      expected: joinLines([
        ...ANSWER_SECTION_LINES.slice(0, -1),
        '',
        ...SUMMARY_LIST_LINES,
      ]),
    },
    {
      name: 'other sections between From and 種別 without an answer section show only the summary list',
      body: joinLines([
        'From: :robot: sample-agent (sample-model)',
        '## Loaded skills',
        'sample-skill',
        '',
        ...SUMMARY_LIST_LINES,
        ...REPORT_TAIL_LINES,
      ]),
      expected: joinLines(SUMMARY_LIST_LINES),
    },
    {
      name: 'a plain paragraph before the answer section does not hide the answer',
      body: joinLines([
        'From: :robot: sample-agent (sample-model)',
        'Some paragraph first.',
        '',
        '## オーナーの質問への回答',
        'Answer text.',
        '',
        '種別: 完了報告',
        '- ゴール: sample goal',
      ]),
      expected: joinLines([
        '## オーナーの質問への回答',
        'Answer text.',
        '',
        '種別: 完了報告',
        '- ゴール: sample goal',
      ]),
    },
    {
      name: 'a 種別 line before the executive summary heading ends the answer section',
      body: joinLines([
        'From: :robot: sample-agent (sample-model)',
        '## オーナーの質問への回答',
        'Answer text.',
        '種別: 完了報告',
        '- ゴール: sample goal',
        '## エグゼクティブサマリ / Executive Summary',
        '種別: 完了報告',
        '- ゴール: sample goal 2',
      ]),
      expected: joinLines([
        '## オーナーの質問への回答',
        'Answer text.',
        '',
        '種別: 完了報告',
        '- ゴール: sample goal 2',
      ]),
    },
    {
      name: 'fenced lines inside the answer section do not end it',
      body: joinLines([
        'From: :robot: sample-agent (sample-model)',
        '## オーナーの質問への回答',
        '```',
        '## sample heading in fence',
        '種別: sample in fence',
        '```',
        'Answer after the fence.',
        '',
        '種別: 完了報告',
        '- ゴール: sample goal',
      ]),
      expected: joinLines([
        '## オーナーの質問への回答',
        '```',
        '## sample heading in fence',
        '種別: sample in fence',
        '```',
        'Answer after the fence.',
        '',
        '種別: 完了報告',
        '- ゴール: sample goal',
      ]),
    },
    {
      name: 'a 種別 line inside a fenced code block is not the summary start',
      body: joinLines([
        'From: :robot: sample-agent (sample-model)',
        '## Loaded skills',
        '```',
        '種別: sample inside fence',
        '```',
        '',
        '種別: 完了報告',
        '- ゴール: sample goal',
      ]),
      expected: joinLines(['種別: 完了報告', '- ゴール: sample goal']),
    },
  ])('$name', ({ body, expected }) => {
    expect(extractLastCommentDisplayText([makeComment(body)])).toBe(expected);
    expect(extractExecutiveSummary(body)).not.toBeNull();
  });

  it('never includes the From line when an answer section is present', () => {
    const body = joinLines([
      'From: :robot: sample-agent (sample-model)',
      ...ANSWER_SECTION_LINES,
      ...SUMMARY_LIST_LINES,
    ]);
    expect(extractLastCommentDisplayText([makeComment(body)])).not.toContain(
      'From:',
    );
  });

  it('keeps the whole body when an answer section has no 種別 line', () => {
    const body = joinLines([
      'From: :robot: sample-agent (sample-model)',
      ...ANSWER_SECTION_LINES,
      'Report time: 2026-01-01T00:00:00Z',
    ]);
    expect(extractExecutiveSummary(body)).toBeNull();
    expect(extractLastCommentDisplayText([makeComment(body)])).toBe(
      body.trim(),
    );
  });
});

const REPORT_SUMMARY =
  'タスクのゴール: Awaiting Owner 一覧にボタンと要約を表示する\n実施内容: ConsoleItemList と ConsoleItemSummary を拡張した\n残りの作業と判断: レビュー待ち';
const ELAPSED_ONLY = '[Elapsed time] 3m 12s — 「Close」を押しました';
const REACTIVATION_NOTICE = `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n- Moved to Awaiting Owner because an owner decision is pending.`;
const DEPENDED_NOTICE = `${DEPENDED_ISSUE_URLS_COMMENT_HEAD} https://github.com/HiromiShikata/repo/issues/1`;
const ESTIMATION_NOTICE = `Estimation field${ESTIMATION_FIELD_CLEARED_COMMENT_SUFFIX}`;
const BULK_OK_NOTICE = `${BULK_OWNER_OK_APPROVAL_COMMENT_HEAD} https://github.com/HiromiShikata/repo/issues/1`;
const OWNER_REPLY = 'Please go ahead with option A.';

describe('extractLastCommentDisplayText pinned fallbacks', () => {
  it.each([
    {
      name: 'report, human reply mentioning a notice head mid-text',
      comments: [
        AGENT_COMMENT,
        `I saw "${REACTIVATION_TRIGGER_COMMENT_HEAD}" in the log, please go ahead.`,
      ],
      expected: `I saw "${REACTIVATION_TRIGGER_COMMENT_HEAD}" in the log, please go ahead.`,
    },
    {
      name: 'report, human reply, elapsed-only',
      comments: [AGENT_COMMENT, OWNER_REPLY, ELAPSED_ONLY],
      expected: OWNER_REPLY,
    },
    {
      name: 'several elapsed-only comments',
      comments: [ELAPSED_ONLY, ELAPSED_ONLY],
      expected: null,
    },
  ])('shows $name', ({ comments, expected }) => {
    expect(extractLastCommentDisplayText(comments.map(makeComment))).toBe(
      expected,
    );
  });
});

describe('extractLastCommentDisplayText skipping TDPM notification comments', () => {
  it.each([
    {
      name: 'agent report followed by a reactivation notice',
      comments: [AGENT_COMMENT, REACTIVATION_NOTICE],
      expected: REPORT_SUMMARY,
    },
    {
      name: 'agent report, reactivation notice, elapsed-only',
      comments: [AGENT_COMMENT, REACTIVATION_NOTICE, ELAPSED_ONLY],
      expected: REPORT_SUMMARY,
    },
    {
      name: 'agent report, elapsed-only, reactivation notice',
      comments: [AGENT_COMMENT, ELAPSED_ONLY, REACTIVATION_NOTICE],
      expected: REPORT_SUMMARY,
    },
    {
      name: 'agent report followed by notices of different heads',
      comments: [
        AGENT_COMMENT,
        DEPENDED_NOTICE,
        REACTIVATION_NOTICE,
        ESTIMATION_NOTICE,
        RATE_LIMIT_SESSION_END_MESSAGE,
        BULK_OK_NOTICE,
      ],
      expected: REPORT_SUMMARY,
    },
    {
      name: 'agent report followed by an estimation-cleared notice',
      comments: [AGENT_COMMENT, ESTIMATION_NOTICE],
      expected: REPORT_SUMMARY,
    },
    {
      name: 'agent report followed by a rate-limit session end notice',
      comments: [AGENT_COMMENT, RATE_LIMIT_SESSION_END_MESSAGE],
      expected: REPORT_SUMMARY,
    },
    {
      name: 'agent report followed by a bulk owner ok notice',
      comments: [AGENT_COMMENT, BULK_OK_NOTICE],
      expected: REPORT_SUMMARY,
    },
    {
      name: 'owner reply after the notice',
      comments: [AGENT_COMMENT, REACTIVATION_NOTICE, OWNER_REPLY],
      expected: OWNER_REPLY,
    },
    {
      name: 'owner reply, then a notice',
      comments: [AGENT_COMMENT, OWNER_REPLY, REACTIVATION_NOTICE],
      expected: OWNER_REPLY,
    },
    {
      name: 'only a notice',
      comments: [REACTIVATION_NOTICE],
      expected: REACTIVATION_NOTICE,
    },
    {
      name: 'only notices',
      comments: [DEPENDED_NOTICE, REACTIVATION_NOTICE],
      expected: REACTIVATION_NOTICE,
    },
    {
      name: 'a notice and an elapsed-only comment',
      comments: [REACTIVATION_NOTICE, ELAPSED_ONLY],
      expected: REACTIVATION_NOTICE,
    },
    {
      name: 'an elapsed-only comment only',
      comments: [ELAPSED_ONLY],
      expected: null,
    },
  ])('shows the expected text for $name', ({ comments, expected }) => {
    expect(extractLastCommentDisplayText(comments.map(makeComment))).toBe(
      expected,
    );
  });

  it('returns null for an empty list', () => {
    expect(extractLastCommentDisplayText([])).toBeNull();
  });
});

describe('summarizeLastCommentBodies', () => {
  it.each([
    {
      name: 'no comments',
      bodies: [],
      expected: null,
    },
    {
      name: 'one plain comment',
      bodies: ['Plain summary'],
      expected: 'Plain summary',
    },
    {
      name: 'the last of several comments',
      bodies: ['older', 'latest'],
      expected: 'latest',
    },
    {
      name: 'an agent report followed by three notification comments',
      bodies: [
        'From: :robot: developer (model)\n\n## エグゼクティブサマリ\n種別: 完了報告\n- 結論: 報告の要点',
        RATE_LIMIT_SESSION_END_MESSAGE,
        RATE_LIMIT_SESSION_END_MESSAGE,
        RATE_LIMIT_SESSION_END_MESSAGE,
      ],
      expected: '種別: 完了報告\n- 結論: 報告の要点',
    },
  ])('returns the display text for $name', ({ bodies, expected }) => {
    expect(summarizeLastCommentBodies(bodies)).toBe(expected);
  });
});
