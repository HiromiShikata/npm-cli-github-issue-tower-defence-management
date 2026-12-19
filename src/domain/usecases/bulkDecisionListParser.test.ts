import { parseBulkDecisionList } from './bulkDecisionListParser';
import { BULK_DECISION_LIST_COMMENT_BODY } from './bulkDecisionListFixture';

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
