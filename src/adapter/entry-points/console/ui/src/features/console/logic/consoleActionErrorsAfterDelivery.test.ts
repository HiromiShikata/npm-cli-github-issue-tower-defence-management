import { removeDeliveredActionFromErrors } from './consoleActionErrorsAfterDelivery';

describe('removeDeliveredActionFromErrors', () => {
  it.each<
    [string, Array<{ id: string; actionIds?: string[] }>, string, unknown]
  >([
    ['no errors', [], 'a', []],
    [
      'drops the error of the delivered action',
      [{ id: 'e1', actionIds: ['a'] }],
      'a',
      [],
    ],
    [
      'keeps an error that does not report the delivered action',
      [{ id: 'e1', actionIds: ['b'] }, { id: 'e2' }],
      'a',
      [{ id: 'e1', actionIds: ['b'] }, { id: 'e2' }],
    ],
    [
      'keeps a multi-action error until its last action is delivered',
      [{ id: 'e1', actionIds: ['a', 'b'] }],
      'a',
      [{ id: 'e1', actionIds: ['b'] }],
    ],
    [
      'drops only the matching error among several',
      [
        { id: 'e1', actionIds: ['a'] },
        { id: 'e2', actionIds: ['c'] },
      ],
      'a',
      [{ id: 'e2', actionIds: ['c'] }],
    ],
  ])('%s', (_name, errors, delivered, expected) => {
    expect(removeDeliveredActionFromErrors(errors, delivered)).toEqual(
      expected,
    );
  });
});
