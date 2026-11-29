import { consoleActionRecordBodyFields } from './consoleActionRecord';

describe('consoleActionRecordBodyFields', () => {
  test.each([
    ['no record', undefined, {}],
    [
      'action without value',
      { action: 'comment' },
      { elapsedAction: 'comment' },
    ],
    [
      'action with value',
      { action: 'set_status', value: 'In Tmux by human' },
      { elapsedAction: 'set_status', elapsedValue: 'In Tmux by human' },
    ],
    [
      'action with empty value kept for cleared depended issue URL',
      { action: 'set_depended_issue_url', value: '' },
      { elapsedAction: 'set_depended_issue_url', elapsedValue: '' },
    ],
  ])('maps %s to request-body fields', (_name, record, expected) => {
    expect(consoleActionRecordBodyFields(record)).toEqual(expected);
  });
});
