import { parseBulkDecisionList } from './bulkDecisionListParser';
import { BULK_DECISION_LIST_COMMENT_BODY } from './bulkDecisionListFixture';
import {
  BULK_DECISION_LIST_2026_12_13_BODY,
  BULK_DECISION_LIST_2026_12_19_BODY,
} from './bulkDecisionListRegressionFixture';

describe('parseBulkDecisionList', () => {
  it('returns each listed issue with every decision that names a highest-percentage option', () => {
    expect(parseBulkDecisionList(BULK_DECISION_LIST_COMMENT_BODY)).toEqual([
      {
        issueUrl: 'https://github.com/example-org/example-repo/issues/10',
        decisions: [
          {
            decisionNumber: 1,
            decisionText: '日本のサイトを見るための VPN の契約先',
            approvedOptionName: 'A社の 2 年プランを契約する',
          },
          {
            decisionNumber: 2,
            decisionText: '3 着の組み合わせ',
            approvedOptionName: '11月の 3 着を借りる',
          },
        ],
      },
      {
        issueUrl: 'https://github.com/example-org/other-repo/issues/20',
        decisions: [
          {
            decisionNumber: 1,
            decisionText: '紹介料を伺う照会をフォームから送るか',
            approvedOptionName: 'この文面で送る',
          },
        ],
      },
    ]);
  });

  it.each([
    ['an empty body', ''],
    ['a body without any issue URL', '- 判断 1: x 割合が最も高い選択肢は `y`'],
    [
      'an item whose only decision line names no option',
      '- t\n  - https://github.com/o/r/issues/1\n  - 判断: 判断はございません。',
    ],
  ])('returns nothing for %s', (_label, body) => {
    expect(parseBulkDecisionList(body)).toEqual([]);
  });

  it('merges the same decision listed twice for one issue into one entry', () => {
    const body = [
      '- t',
      '  - https://github.com/o/r/issues/1',
      '  - 判断 1: q 割合が最も高い選択肢は `x`（80%）です。',
      '- t',
      '  - https://github.com/o/r/issues/1',
      '  - 判断 1: q 割合が最も高い選択肢は `x`（80%）です。',
    ].join('\n');
    expect(parseBulkDecisionList(body)).toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/1',
        decisions: [
          { decisionNumber: 1, decisionText: 'q', approvedOptionName: 'x' },
        ],
      },
    ]);
  });

  it.each([
    [
      'indented issue entries attach decisions to the nearest issue URL',
      [
        '3.',
        '   - https://github.com/example-owner/example-repo/issues/101',
        '     - 判断 1: first 割合が最も高い選択肢は `A`（60%）です。',
        '   - https://github.com/example-owner/example-repo/issues/102',
        '       - 判断 2: second 割合が最も高い選択肢は `B`（70%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/101',
          decisions: [
            {
              decisionNumber: 1,
              decisionText: 'first',
              approvedOptionName: 'A',
            },
          ],
        },
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/102',
          decisions: [
            {
              decisionNumber: 2,
              decisionText: 'second',
              approvedOptionName: 'B',
            },
          ],
        },
      ],
    ],
    [
      'issuecomment URLs are not issue entries',
      [
        '  - https://github.com/example-owner/example-repo/issues/101#issuecomment-1',
        '    - 判断 1: ignored 割合が最も高い選択肢は `A`（60%）です。',
        '  - https://github.com/example-owner/example-repo/issues/102',
        '    - 判断 2: kept 割合が最も高い選択肢は `B`（70%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/102',
          decisions: [
            {
              decisionNumber: 2,
              decisionText: 'kept',
              approvedOptionName: 'B',
            },
          ],
        },
      ],
    ],
    [
      'the two-line decision form extracts the decision record',
      [
        '  - https://github.com/example-owner/example-repo/issues/103',
        '    - 判断 3: choose the option',
        '    - 最も割合の高い選択肢: `C`（80%）',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/103',
          decisions: [
            {
              decisionNumber: 3,
              decisionText: 'choose the option',
              approvedOptionName: 'C',
            },
          ],
        },
      ],
    ],
    [
      'one-line and two-line decisions coexist',
      [
        '  - https://github.com/example-owner/example-repo/issues/104',
        '    - 判断 1: one-line 割合が最も高い選択肢は `A`（55%）です。',
        '  - https://github.com/example-owner/example-repo/issues/105',
        '    - 判断 2: two-line',
        '    - 最も割合の高い選択肢: `B`（65%）',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/104',
          decisions: [
            {
              decisionNumber: 1,
              decisionText: 'one-line',
              approvedOptionName: 'A',
            },
          ],
        },
        {
          issueUrl: 'https://github.com/example-owner/example-repo/issues/105',
          decisions: [
            {
              decisionNumber: 2,
              decisionText: 'two-line',
              approvedOptionName: 'B',
            },
          ],
        },
      ],
    ],
    [
      'a one-line decision URL does not create a new issue entry',
      [
        '  - https://github.com/o/r/issues/1',
        '    - 判断 1: see https://github.com/o/r/issues/9 割合が最も高い選択肢は `A`（60%）です。',
        '    - 判断 2: x 割合が最も高い選択肢は `B`（60%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/1',
          decisions: [
            {
              decisionNumber: 1,
              decisionText: 'see https://github.com/o/r/issues/9',
              approvedOptionName: 'A',
            },
            {
              decisionNumber: 2,
              decisionText: 'x',
              approvedOptionName: 'B',
            },
          ],
        },
      ],
    ],
    [
      'a two-line decision URL does not create a new issue entry',
      [
        '  - https://github.com/o/r/issues/1',
        '    - 判断 1: see https://github.com/o/r/issues/9',
        '    - 最も割合の高い選択肢: `A`（60%）',
        '    - 判断 2: x',
        '    - 最も割合の高い選択肢: `B`（60%）',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/1',
          decisions: [
            {
              decisionNumber: 1,
              decisionText: 'see https://github.com/o/r/issues/9',
              approvedOptionName: 'A',
            },
            {
              decisionNumber: 2,
              decisionText: 'x',
              approvedOptionName: 'B',
            },
          ],
        },
      ],
    ],
    [
      'a nested non-decision URL does not replace the preceding issue',
      [
        '  - https://github.com/o/r/issues/1',
        '      - 関連: https://github.com/o/r/issues/9',
        '      - 判断 1: x 割合が最も高い選択肢は `A`（60%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/1',
          decisions: [
            {
              decisionNumber: 1,
              decisionText: 'x',
              approvedOptionName: 'A',
            },
          ],
        },
      ],
    ],
    [
      'a bare URL bullet remains an issue entry',
      [
        '- https://github.com/o/r/issues/1',
        '  - 判断 1: x 割合が最も高い選択肢は `A`（60%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/1',
          decisions: [
            {
              decisionNumber: 1,
              decisionText: 'x',
              approvedOptionName: 'A',
            },
          ],
        },
      ],
    ],
    [
      'a nested bare URL starts the nearest issue entry',
      [
        '  - https://github.com/o/r/issues/1',
        '    - https://github.com/o/r/issues/9',
        '    - 判断 1: x 割合が最も高い選択肢は `A`（60%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/9',
          decisions: [
            { decisionNumber: 1, decisionText: 'x', approvedOptionName: 'A' },
          ],
        },
      ],
    ],
    [
      'a prefixed URL is not an issue line and keeps the preceding attachment',
      [
        '  - https://github.com/o/r/issues/1',
        '    - 関連: https://github.com/o/r/issues/9',
        '    - 判断 1: x 割合が最も高い選択肢は `A`（60%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/1',
          decisions: [
            { decisionNumber: 1, decisionText: 'x', approvedOptionName: 'A' },
          ],
        },
      ],
    ],
    [
      'a decision before an issue line is dropped',
      [
        '    - 判断 1: before 割合が最も高い選択肢は `A`（60%）です。',
        '  - https://github.com/o/r/issues/1',
      ].join('\n'),
      [],
    ],
    [
      'an issuecomment URL does not provide an attachment',
      [
        '  - https://github.com/o/r/issues/5#issuecomment-9',
        '    - 判断 1: dropped 割合が最も高い選択肢は `A`（60%）です。',
      ].join('\n'),
      [],
    ],
    [
      'a deeper issue URL is the nearest preceding issue',
      [
        '  - https://github.com/o/r/issues/1',
        '    - https://github.com/o/r/issues/2',
        '    - 判断 1: z 割合が最も高い選択肢は `C`（60%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/2',
          decisions: [
            { decisionNumber: 1, decisionText: 'z', approvedOptionName: 'C' },
          ],
        },
      ],
    ],
    [
      'a non-issue line does not reset the attachment',
      [
        '  - https://github.com/o/r/issues/1',
        '  - 判断 1: a 割合が最も高い選択肢は `A`（60%）です。',
        '- 内容',
        '  - 判断 2: b 割合が最も高い選択肢は `B`（60%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/1',
          decisions: [
            { decisionNumber: 1, decisionText: 'a', approvedOptionName: 'A' },
            { decisionNumber: 2, decisionText: 'b', approvedOptionName: 'B' },
          ],
        },
      ],
    ],
    [
      'a markdown-link issue header attaches its decision',
      [
        '  - [t](https://github.com/o/r/issues/2)',
        '    - 判断 1: y 割合が最も高い選択肢は `B`（70%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/2',
          decisions: [
            { decisionNumber: 1, decisionText: 'y', approvedOptionName: 'B' },
          ],
        },
      ],
    ],
    [
      'an issuecomment line does not replace a preceding issue',
      [
        '  - https://github.com/o/r/issues/1',
        '    - https://github.com/o/r/issues/5#issuecomment-9',
        '    - 判断 1: x 割合が最も高い選択肢は `A`（60%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/1',
          decisions: [
            { decisionNumber: 1, decisionText: 'x', approvedOptionName: 'A' },
          ],
        },
      ],
    ],
    [
      'a markdown-link issue header starts an issue entry',
      [
        '  - [t](https://github.com/o/r/issues/2)',
        '    - 判断 1: y 割合が最も高い選択肢は `B`（70%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/2',
          decisions: [
            { decisionNumber: 1, decisionText: 'y', approvedOptionName: 'B' },
          ],
        },
      ],
    ],
    [
      'an issue under a shallower numbered line starts its own block',
      [
        '3. section',
        '   - https://github.com/o/r/issues/5',
        '      - 判断 1: z 割合が最も高い選択肢は `C`（50%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/5',
          decisions: [
            { decisionNumber: 1, decisionText: 'z', approvedOptionName: 'C' },
          ],
        },
      ],
    ],
    [
      'sibling issues at the same indentation each own their decisions',
      [
        '  - https://github.com/o/r/issues/6',
        '    - 判断 1: first 割合が最も高い選択肢は `D`（40%）です。',
        '  - https://github.com/o/r/issues/7',
        '    - 判断 2: second 割合が最も高い選択肢は `E`（50%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/6',
          decisions: [
            {
              decisionNumber: 1,
              decisionText: 'first',
              approvedOptionName: 'D',
            },
          ],
        },
        {
          issueUrl: 'https://github.com/o/r/issues/7',
          decisions: [
            {
              decisionNumber: 2,
              decisionText: 'second',
              approvedOptionName: 'E',
            },
          ],
        },
      ],
    ],
    [
      'a shallower non-issue bullet does not close the issue attachment',
      [
        '  - https://github.com/o/r/issues/1',
        '  - 判断 1: a 割合が最も高い選択肢は `A`（60%）です。',
        '- 内容',
        '  - 判断 2: b 割合が最も高い選択肢は `B`（60%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/1',
          decisions: [
            { decisionNumber: 1, decisionText: 'a', approvedOptionName: 'A' },
            { decisionNumber: 2, decisionText: 'b', approvedOptionName: 'B' },
          ],
        },
      ],
    ],
    [
      'an issuecomment URL after a non-issue line keeps the attachment',
      [
        '  - https://github.com/o/r/issues/1',
        '  - 判断 1: a 割合が最も高い選択肢は `A`（60%）です。',
        '- 内容',
        '  - https://github.com/o/r/issues/5#issuecomment-9',
        '  - 判断 2: b 割合が最も高い選択肢は `B`（60%）です。',
      ].join('\n'),
      [
        {
          issueUrl: 'https://github.com/o/r/issues/1',
          decisions: [
            { decisionNumber: 1, decisionText: 'a', approvedOptionName: 'A' },
            { decisionNumber: 2, decisionText: 'b', approvedOptionName: 'B' },
          ],
        },
      ],
    ],
  ])('%s', (_label, body, expected) => {
    expect(parseBulkDecisionList(body)).toEqual(expected);
  });

  it.each([
    ['2026-12-13', BULK_DECISION_LIST_2026_12_13_BODY, 70, 50],
    ['2026-12-19', BULK_DECISION_LIST_2026_12_19_BODY, null, null],
  ])(
    'matches the independent oracle for the %s regression fixture',
    (_label, body, expectedDecisionCount, expectedIssueCount) => {
      const oracle = scanRegressionFixture(body);
      if (expectedDecisionCount !== null) {
        expect(oracle.decisions).toHaveLength(expectedDecisionCount);
      }
      if (expectedIssueCount !== null) {
        expect(
          new Set(oracle.decisions.map((decision) => decision.issueUrl)).size,
        ).toBe(expectedIssueCount);
      }

      const parsed = parseBulkDecisionList(body);
      const parsedDecisions = parsed.flatMap((item) =>
        item.decisions.map((decision) => ({
          issueUrl: item.issueUrl,
          decision,
        })),
      );
      expect(parsedDecisions).toHaveLength(oracle.decisions.length);
      for (const { issueUrl, decision } of parsedDecisions) {
        const expected = oracle.decisions.find(
          (candidate) =>
            candidate.issueUrl === issueUrl &&
            candidate.decisionNumber === decision.decisionNumber,
        );
        expect(expected).toBeDefined();
        expect(decision.decisionText).toBe(expected?.decisionText);
        expect(decision.approvedOptionName).toBe(expected?.approvedOptionName);
        expect(expected?.sourceLine).toContain(`（${expected?.percentage}%）`);
      }
    },
  );

  it('only parses decisions under the current report heading', () => {
    const body = [
      '## 前日の結果',
      '- 前日の報告',
      '  - https://github.com/o/r/issues/1',
      '  - 判断 1: old decision 割合が最も高い選択肢は `old`（100%）です。',
      '## 今の結果',
      '- 今の報告',
      '  - https://github.com/o/r/issues/2',
      '  - 判断 1: current decision 割合が最も高い選択肢は `current`（100%）です。',
    ].join('\n');

    expect(parseBulkDecisionList(body)).toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/2',
        decisions: [
          {
            decisionNumber: 1,
            decisionText: 'current decision',
            approvedOptionName: 'current',
          },
        ],
      },
    ]);
  });
});

type OracleDecision = {
  issueUrl: string;
  decisionNumber: number;
  decisionText: string;
  approvedOptionName: string;
  percentage: number;
  sourceLine: string;
};

const scanRegressionFixture = (
  body: string,
): { decisions: OracleDecision[] } => {
  const issueUrlPattern = 'https://github\\.com/[^/\\s]+/[^/\\s]+/issues/\\d+';
  const issueLinePattern = new RegExp(
    `^(\\s*)- (?:(${issueUrlPattern})|\\[[^\\]]+\\]\\((${issueUrlPattern})\\))$`,
  );
  const oneLineDecisionPattern =
    /^\s+- 判断 (\d+): (.*?)\s*割合が最も高い選択肢は `([^`]+)`（(\d+)%）/;
  const decisionPattern = /^\s+- 判断 (\d+): (.*)$/;
  const choicePattern = /^\s+- 最も割合の高い選択肢: `([^`]+)`（(\d+)%）/;
  const precedingIssues: Array<{ issueUrl: string; indentation: number }> = [];
  const lines = body.split('\n');
  const decisions: OracleDecision[] = [];

  const findAttachedIssue = (decisionIndentation: number) => {
    for (let index = precedingIssues.length - 1; index >= 0; index -= 1) {
      const issue = precedingIssues[index];
      if (issue.indentation <= decisionIndentation) {
        return issue;
      }
    }
    return undefined;
  };

  for (const [lineIndex, line] of lines.entries()) {
    const indentation = line.search(/\S/);
    const oneLineMatch = oneLineDecisionPattern.exec(line);
    if (oneLineMatch !== null) {
      const issue = findAttachedIssue(indentation);
      if (issue !== undefined) {
        decisions.push({
          issueUrl: issue.issueUrl,
          decisionNumber: Number(oneLineMatch[1]),
          decisionText: oneLineMatch[2],
          approvedOptionName: oneLineMatch[3],
          percentage: Number(oneLineMatch[4]),
          sourceLine: line,
        });
      }
      continue;
    }
    const decisionMatch = decisionPattern.exec(line);
    const choiceMatch = choicePattern.exec(lines[lineIndex + 1] ?? '');
    if (decisionMatch !== null && choiceMatch !== null) {
      const issue = findAttachedIssue(indentation);
      if (issue !== undefined) {
        decisions.push({
          issueUrl: issue.issueUrl,
          decisionNumber: Number(decisionMatch[1]),
          decisionText: decisionMatch[2],
          approvedOptionName: choiceMatch[1],
          percentage: Number(choiceMatch[2]),
          sourceLine: lines[lineIndex + 1],
        });
      }
      continue;
    }
    const issueMatch = issueLinePattern.exec(line);
    if (issueMatch !== null) {
      const issueUrl = issueMatch[2] ?? issueMatch[3];
      if (issueUrl === undefined) {
        continue;
      }
      precedingIssues.push({
        issueUrl,
        indentation: issueMatch[1].length,
      });
    }
  }
  return { decisions };
};
