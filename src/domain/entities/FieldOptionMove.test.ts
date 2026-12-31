import { moveFieldOption } from './FieldOptionMove';

type Option = { id: string };

describe('moveFieldOption', () => {
  const options: Option[] = [{ id: 'one' }, { id: 'two' }, { id: 'three' }];

  const cases: Array<{
    name: string;
    optionId: string;
    direction: 'up' | 'down';
    expected: string[] | null;
  }> = [
    {
      name: 'up',
      optionId: 'two',
      direction: 'up',
      expected: ['two', 'one', 'three'],
    },
    {
      name: 'down',
      optionId: 'two',
      direction: 'down',
      expected: ['one', 'three', 'two'],
    },
    { name: 'first up', optionId: 'one', direction: 'up', expected: null },
    { name: 'last down', optionId: 'three', direction: 'down', expected: null },
    {
      name: 'unknown option id',
      optionId: 'missing',
      direction: 'up',
      expected: null,
    },
  ];

  it.each(cases)('$name', ({ optionId, direction, expected }) => {
    const moved = moveFieldOption(options, optionId, direction);
    expect(moved === null ? null : moved.map((option) => option.id)).toEqual(
      expected,
    );
    expect(options.map((option) => option.id)).toEqual(['one', 'two', 'three']);
  });
});
