import { sortFieldOptionsByColor } from './FieldOptionColorOrder';
import type { FieldOption } from './Project';

const option = (id: string, color: FieldOption['color']): FieldOption => ({
  id,
  name: `Option ${id}`,
  color,
  description: `Description ${id}`,
});

describe('sortFieldOptionsByColor', () => {
  it.each<{
    name: string;
    input: FieldOption['color'][];
    expected: FieldOption['color'][];
  }>([
    {
      name: 'already sorted',
      input: [
        'RED',
        'YELLOW',
        'BLUE',
        'GREEN',
        'ORANGE',
        'PINK',
        'PURPLE',
        'GRAY',
      ],
      expected: [
        'RED',
        'YELLOW',
        'BLUE',
        'GREEN',
        'ORANGE',
        'PINK',
        'PURPLE',
        'GRAY',
      ],
    },
    {
      name: 'reversed',
      input: [
        'GRAY',
        'PURPLE',
        'PINK',
        'ORANGE',
        'GREEN',
        'BLUE',
        'YELLOW',
        'RED',
      ],
      expected: [
        'RED',
        'YELLOW',
        'BLUE',
        'GREEN',
        'ORANGE',
        'PINK',
        'PURPLE',
        'GRAY',
      ],
    },
    {
      name: 'all colors present',
      input: [
        'GRAY',
        'RED',
        'GREEN',
        'PURPLE',
        'YELLOW',
        'PINK',
        'BLUE',
        'ORANGE',
      ],
      expected: [
        'RED',
        'YELLOW',
        'BLUE',
        'GREEN',
        'ORANGE',
        'PINK',
        'PURPLE',
        'GRAY',
      ],
    },
  ])('sorts $name', ({ input, expected }) => {
    const inputOptions = input.map((color, index) =>
      option(`${color}-${index}`, color),
    );
    expect(
      sortFieldOptionsByColor(inputOptions).map(
        (fieldOption: FieldOption) => fieldOption.color,
      ),
    ).toEqual(expected);
  });

  it('keeps the relative order within each color', () => {
    const input = [
      option('blue-1', 'BLUE'),
      option('red-1', 'RED'),
      option('blue-2', 'BLUE'),
      option('red-2', 'RED'),
    ];
    expect(
      sortFieldOptionsByColor(input).map(
        (fieldOption: FieldOption) => fieldOption.id,
      ),
    ).toEqual(['red-1', 'red-2', 'blue-1', 'blue-2']);
  });

  it.each<{ name: string; input: FieldOption[] }>([
    { name: 'empty list', input: [] },
    { name: 'single item', input: [option('only', 'PURPLE')] },
  ])('handles $name', ({ input }) => {
    expect(sortFieldOptionsByColor(input)).toEqual(input);
  });

  it('does not mutate the input array or its options', () => {
    const input = [option('gray', 'GRAY'), option('red', 'RED')];
    const snapshot = structuredClone(input);
    const result = sortFieldOptionsByColor(input);
    expect(input).toEqual(snapshot);
    expect(result).not.toBe(input);
    expect(result).toEqual([snapshot[1], snapshot[0]]);
  });
});
