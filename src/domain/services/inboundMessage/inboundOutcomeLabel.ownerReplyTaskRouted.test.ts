import {
  gmailLabelNameForOutcome,
  labelNameForOutcome,
} from './inboundOutcomeLabel';
import type { InboundOutcome } from '../../entities/inboundMessage/InboundOutcome';

const names = {
  recorded: '確認済み/タスクに記録',
  newTask: '新規タスク',
  noAction: '確認済み/対応不要',
};

const existingNames = {
  recorded: '記録済み',
  newTask: '新規タスク',
  noAction: '確認済み/対応不要',
};

describe('inbound outcome labels', () => {
  it('maps an owner reply task route to the task-recorded label', () => {
    expect(labelNameForOutcome('ownerReplyTaskRouted', names)).toBe(
      '確認済み/タスクに記録',
    );
  });

  it('maps an owner reply task route to the Gmail label of the recorded outcome', () => {
    expect(gmailLabelNameForOutcome('ownerReplyTaskRouted', names)).toBe(
      '確認済み/タスクに記録',
    );
  });

  it.each([
    ['skipped', '確認済み/対応不要'],
    ['calendarNotificationExcluded', '確認済み/対応不要'],
    ['recordedWithoutDestination', '確認済み/対応不要'],
    ['recordedToDigest', '確認済み/対応不要'],
    ['recorded', '記録済み'],
    ['actionOnExistingTask', '記録済み'],
    ['taskCreated', '新規タスク'],
    ['threadMatchedWoken', '記録済み'],
    ['threadMatchedNotWoken', '記録済み'],
    ['ignored', '確認済み/対応不要'],
    ['consumedByAgent', '確認済み/対応不要'],
    ['dmarcAggregateAllPass', '確認済み/対応不要'],
    ['unjudged', null],
    ['failed', null],
  ] satisfies [InboundOutcome, string | null][])(
    '%s keeps its existing label mapping',
    (outcome, expected) => {
      expect(labelNameForOutcome(outcome, existingNames)).toBe(expected);
    },
  );

  it.each([
    ['rateLimited', null],
    ['searchRateLimited', null],
    ['skipped', null],
  ] as const)('%s remains unlabeled by Gmail', (outcome, expected) => {
    expect(gmailLabelNameForOutcome(outcome, existingNames)).toBe(expected);
  });
});
