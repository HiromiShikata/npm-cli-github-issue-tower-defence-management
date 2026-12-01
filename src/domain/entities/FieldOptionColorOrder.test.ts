import {
  fieldOptionColorRank,
  findInsertIndexByColorOrder,
  sortFieldOptionsByColor,
} from './FieldOptionColorOrder';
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

describe('fieldOptionColorRank', () => {
  const cases: Array<[FieldOption['color'], number]> = [
    ['RED', 0],
    ['YELLOW', 1],
    ['BLUE', 2],
    ['GREEN', 3],
    ['ORANGE', 4],
    ['PINK', 5],
    ['PURPLE', 6],
    ['GRAY', 7],
  ];

  it('returns the index of every color in the required order', () => {
    for (const [color, expectedRank] of cases) {
      expect(fieldOptionColorRank(color)).toBe(expectedRank);
    }
  });
});

describe('findInsertIndexByColorOrder', () => {
  it.each<{
    name: string;
    existingColors: FieldOption['color'][];
    missingColor: FieldOption['color'];
    expectedIndex: number;
  }>([
    {
      name: 'A1 duplicate colors around the missing yellow option',
      existingColors: ['RED', 'YELLOW', 'GRAY', 'GRAY', 'RED'],
      missingColor: 'YELLOW',
      expectedIndex: 2,
    },
    {
      name: 'A2 interleaved colors B missing yellow option',
      existingColors: [
        'RED',
        'GRAY',
        'RED',
        'RED',
        'RED',
        'YELLOW',
        'YELLOW',
        'GRAY',
        'BLUE',
        'GRAY',
      ],
      missingColor: 'YELLOW',
      expectedIndex: 7,
    },
    {
      name: 'A3 interleaved colors A missing yellow option',
      existingColors: [
        'RED',
        'RED',
        'GRAY',
        'RED',
        'RED',
        'RED',
        'RED',
        'GRAY',
        ...Array.from({ length: 7 }, () => 'YELLOW' as const),
        'GRAY',
        ...Array.from({ length: 2 }, () => 'YELLOW' as const),
        'GRAY',
        ...Array.from({ length: 2 }, () => 'YELLOW' as const),
        ...Array.from({ length: 10 }, () => 'BLUE' as const),
        ...Array.from({ length: 10 }, () => 'GRAY' as const),
      ],
      missingColor: 'YELLOW',
      expectedIndex: 7,
    },
    {
      name: 'A4 sorted missing yellow option',
      existingColors: ['RED', 'RED', 'YELLOW', 'YELLOW', 'BLUE', 'GRAY'],
      missingColor: 'YELLOW',
      expectedIndex: 4,
    },
    {
      name: 'A5 missing blue after yellow options',
      existingColors: ['RED', 'YELLOW', 'YELLOW', 'GRAY'],
      missingColor: 'BLUE',
      expectedIndex: 3,
    },
    {
      name: 'A6 missing red after leading red options',
      existingColors: ['RED', 'RED', 'YELLOW', 'GRAY'],
      missingColor: 'RED',
      expectedIndex: 2,
    },
    {
      name: 'empty list',
      existingColors: [],
      missingColor: 'BLUE',
      expectedIndex: 0,
    },
    {
      name: 'only gray missing red',
      existingColors: ['GRAY'],
      missingColor: 'RED',
      expectedIndex: 0,
    },
    {
      name: 'only red and gray missing yellow',
      existingColors: ['RED', 'GRAY'],
      missingColor: 'YELLOW',
      expectedIndex: 1,
    },
  ])('inserts $name', ({ existingColors, missingColor, expectedIndex }) => {
    expect(findInsertIndexByColorOrder(existingColors, missingColor)).toBe(
      expectedIndex,
    );
  });

  it.each<{
    name: string;
    existingColors: FieldOption['color'][];
    missingColors: FieldOption['color'][];
    expectedIndices: number[];
  }>([
    {
      name: 'applies the sequence B',
      existingColors: [
        'RED',
        'GRAY',
        'RED',
        'RED',
        'RED',
        'YELLOW',
        'YELLOW',
        'GRAY',
        'BLUE',
        'GRAY',
      ],
      missingColors: ['YELLOW', 'BLUE'],
      expectedIndices: [7, 8],
    },
    {
      name: 'applies the sequence A',
      existingColors: [
        'RED',
        'RED',
        'GRAY',
        'RED',
        'RED',
        'RED',
        'RED',
        'GRAY',
        ...Array.from({ length: 7 }, () => 'YELLOW' as const),
        'GRAY',
        ...Array.from({ length: 2 }, () => 'YELLOW' as const),
        'GRAY',
        ...Array.from({ length: 2 }, () => 'YELLOW' as const),
        ...Array.from({ length: 10 }, () => 'BLUE' as const),
        ...Array.from({ length: 10 }, () => 'GRAY' as const),
      ],
      missingColors: ['YELLOW', 'BLUE'],
      expectedIndices: [7, 32],
    },
  ])(
    'inserts sequentially for $name',
    ({ existingColors, missingColors, expectedIndices }) => {
      const colors = [...existingColors];
      const actualIndices = missingColors.map((missingColor) => {
        const index = findInsertIndexByColorOrder(colors, missingColor);
        colors.splice(index, 0, missingColor);
        return index;
      });
      expect(actualIndices).toEqual(expectedIndices);
    },
  );
});
