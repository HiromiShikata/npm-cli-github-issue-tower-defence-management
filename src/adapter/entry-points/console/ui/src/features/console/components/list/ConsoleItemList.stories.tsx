import type { Meta, StoryObj } from '@storybook/react-vite';
import { REACTIVATION_TRIGGER_COMMENT_HEAD } from '../../../../../../../../../domain/usecases/dependencyNotificationCommentHeads';
import { extractLastCommentDisplayText } from '../../../../../../consoleExecutiveSummary';
import { buildConsoleListRows } from '../../logic/grouping';
import type { ConsoleOverlay } from '../../logic/types';
import {
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
  consoleStoryColorsFixture,
} from '../../testing/fixtures';
import { ConsoleItemList } from './ConsoleItemList';

const prsItems = consoleListItemsFixture.filter((item) => item.isPr);
const prsRows = buildConsoleListRows(prsItems, {}, []);
const prsExecutiveSummaries = Object.fromEntries(
  prsItems.map((item) => [
    item.projectItemId,
    'タスクのゴール: awaiting quality check 一覧に OK ボタンと executive summary を表示する\n実施内容: ConsoleItemList に props を追加し ConsolePage から渡すように実装\n残りの作業と判断: なし',
  ]),
);

const headinglessAgentReportBody = [
  'From: :robot: sample-agent (sample-model)',
  '',
  '種別: 判断依頼 1 件',
  '- ゴール: サンプルのゴール',
  '- 判断 1: サンプルの判断',
  '  - 42% ｜ `案A`: サンプルの説明',
  '- 残作業: なし',
  '',
  'Report time: 2026-11-29T00:00:00Z',
  '',
  '## Loaded skills',
  'sample-skill',
].join('\n');
const headinglessAgentReportSummary = extractLastCommentDisplayText([
  {
    id: 1,
    author: 'bot',
    body: headinglessAgentReportBody,
    createdAt: '2026-11-29T00:00:00.000Z',
  },
]);
const headinglessAgentReportExecutiveSummaries = Object.fromEntries(
  prsItems.map((item) => [item.projectItemId, headinglessAgentReportSummary]),
);

const ownerAnswerAgentReportBody = [
  'From: :robot: sample-agent (sample-model)',
  '',
  '## オーナーの質問への回答',
  '',
  '- サンプルの質問への回答です。',
  '  - 補足の箇条書きです。',
  '',
  '種別: 調査報告',
  '',
  '- ゴール: サンプルのゴール',
  '- 結論: サンプルの結論',
  '- 残作業:',
  '  - なし',
  '',
  'Report time: 2026-11-29T00:00:00Z',
  '',
  '## Loaded skills',
  'sample-skill',
].join('\n');
const ownerAnswerAgentReportSummary = extractLastCommentDisplayText([
  {
    id: 1,
    author: 'bot',
    body: ownerAnswerAgentReportBody,
    createdAt: '2026-11-29T00:00:00.000Z',
  },
]);
const ownerAnswerAgentReportExecutiveSummaries = Object.fromEntries(
  prsItems.map((item) => [item.projectItemId, ownerAnswerAgentReportSummary]),
);

const trailingNoticeAgentReportBody = [
  'From: :robot: developer (claude-sonnet-5-5)',
  '',
  '## エグゼクティブサマリ',
  '',
  '種別: 判断依頼 1 件',
  '- ゴール: サンプル商品を購入する',
  '- 結論: 候補は 2 点に絞り込み済み',
  '- 判断 1: 購入する商品の選択',
  '  - 60% ｜ `商品A`: 価格が低い',
  '  - 40% ｜ `商品B`: 納期が短い',
  '- 残作業: 選択後に注文する',
  '',
  'Report time: 2026-12-10T00:00:00Z',
  '',
  '## Loaded skills',
  'sample-skill',
].join('\n');
const trailingReactivationNoticeBody = `${REACTIVATION_TRIGGER_COMMENT_HEAD}\n- Depended Issue URL: not set\n- Next Action Date: 2026-12-11\n- Moved to Awaiting Owner because an owner decision is pending.`;
const trailingNoticeSummary = extractLastCommentDisplayText([
  {
    id: 1,
    author: 'bot',
    body: trailingNoticeAgentReportBody,
    createdAt: '2026-12-10T00:00:00.000Z',
  },
  {
    id: 2,
    author: 'bot',
    body: trailingReactivationNoticeBody,
    createdAt: '2026-12-10T00:01:00.000Z',
  },
]);
const trailingNoticeExecutiveSummaries = Object.fromEntries(
  prsItems.map((item) => [item.projectItemId, trailingNoticeSummary]),
);

const meta: Meta<typeof ConsoleItemList> = {
  title: 'Console/ConsoleItemList',
  component: ConsoleItemList,
  args: {
    now: Date.parse('2026-06-19T12:00:00.000Z'),
    statusOptions: consoleStatusOptionsFixture,
  },
};

export default meta;

type Story = StoryObj<typeof ConsoleItemList>;

export const WithStoryGroups: Story = {
  args: {
    rows: buildConsoleListRows(consoleListItemsFixture, {}, []),
    storyColors: consoleStoryColorsFixture,
    activeItemId: null,
    isLoading: false,
    error: null,
    onSelectItem: () => {},
  },
};

export const Loading: Story = {
  args: {
    rows: [],
    storyColors: {},
    activeItemId: null,
    isLoading: true,
    error: null,
    onSelectItem: () => {},
  },
};

export const Empty: Story = {
  args: {
    rows: [],
    storyColors: {},
    activeItemId: null,
    isLoading: false,
    error: null,
    onSelectItem: () => {},
  },
};

export const ErrorState: Story = {
  args: {
    rows: [],
    storyColors: {},
    activeItemId: null,
    isLoading: false,
    error: 'HTTP 404',
    onSelectItem: () => {},
  },
};

const staleOverlay: ConsoleOverlay = {
  PVTI_lADOABCD1234zgABCD01: {
    ts: 100,
    mode: 'prs',
    story: { name: 'OldStory', color: 'GRAY' },
  },
};

export const StaleOverlayBefore: Story = {
  args: {
    rows: buildConsoleListRows([consoleListItemsFixture[0]], staleOverlay, []),
    storyColors: consoleStoryColorsFixture,
    activeItemId: null,
    isLoading: false,
    error: null,
    onSelectItem: () => {},
  },
};

export const StaleOverlayAfter: Story = {
  args: {
    rows: buildConsoleListRows(
      [consoleListItemsFixture[0]],
      staleOverlay,
      [],
      '2026-08-24T00:00:00Z',
    ),
    storyColors: consoleStoryColorsFixture,
    activeItemId: null,
    isLoading: false,
    error: null,
    onSelectItem: () => {},
  },
};

export const PrsTabWithActions: Story = {
  args: {
    rows: prsRows,
    storyColors: consoleStoryColorsFixture,
    statusOptions: consoleStatusOptionsFixture,
    activeItemId: null,
    isLoading: false,
    error: null,
    onSelectItem: () => {},
    executiveSummaries: prsExecutiveSummaries,
    onOkAndAwaitingWorkspace: () => {},
  },
};

export const PrsTabWithHeadinglessAgentReport: Story = {
  args: {
    rows: prsRows,
    storyColors: consoleStoryColorsFixture,
    statusOptions: consoleStatusOptionsFixture,
    activeItemId: null,
    isLoading: false,
    error: null,
    onSelectItem: () => {},
    executiveSummaries: headinglessAgentReportExecutiveSummaries,
    onOkAndAwaitingWorkspace: () => {},
  },
};

export const PrsTabWithOwnerAnswerAgentReport: Story = {
  args: {
    rows: prsRows,
    storyColors: consoleStoryColorsFixture,
    statusOptions: consoleStatusOptionsFixture,
    activeItemId: null,
    isLoading: false,
    error: null,
    onSelectItem: () => {},
    executiveSummaries: ownerAnswerAgentReportExecutiveSummaries,
    onOkAndAwaitingWorkspace: () => {},
  },
};

export const PrsTabWithAgentReportAndTrailingReactivationNotice: Story = {
  args: {
    rows: prsRows,
    storyColors: consoleStoryColorsFixture,
    statusOptions: consoleStatusOptionsFixture,
    activeItemId: null,
    isLoading: false,
    error: null,
    onSelectItem: () => {},
    executiveSummaries: trailingNoticeExecutiveSummaries,
    onOkAndAwaitingWorkspace: () => {},
  },
};
