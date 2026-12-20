import {
  FIELD_OPTION_COLOR_ORDER,
  sortFieldOptionsByColor,
} from './FieldOptionColorOrder';
import type { FieldOption } from './Project';
import {
  fieldOptionColorRank,
  findInsertIndexByColorOrder,
} from './FieldOptionColorOrder';

const option = (id: string, color: FieldOption['color']): FieldOption => ({
  id,
  name: `Option ${id}`,
  color,
  description: `Description ${id}`,
});

describe('sortFieldOptionsByColor', () => {
  it('exports the sort-by-color order', () => {
    expect(FIELD_OPTION_COLOR_ORDER).toEqual([
      'RED',
      'YELLOW',
      'BLUE',
      'GREEN',
      'ORANGE',
      'PINK',
      'PURPLE',
      'GRAY',
    ]);
  });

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
  it('returns the index of every color in the color order', () => {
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
    for (const [color, expectedRank] of cases) {
      expect(fieldOptionColorRank(color)).toBe(expectedRank);
    }
  });
});

describe('findInsertIndexByColorOrder', () => {
  it('returns the insertion index for each board', () => {
    const cases: Array<{
      name: string;
      existingColors: FieldOption['color'][];
      missingColor: FieldOption['color'];
      preferredInsertIndex: number;
      expectedIndex: number;
    }> = [
      {
        name: 'interleaved colors B takes the preferred index after the routine option',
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
        preferredInsertIndex: 5,
        expectedIndex: 5,
      },
      {
        name: 'interleaved colors B falls back to the largest index with the fewest inversions',
        existingColors: [
          'RED',
          'GRAY',
          'RED',
          'RED',
          'RED',
          'YELLOW',
          'YELLOW',
          'YELLOW',
          'GRAY',
          'BLUE',
          'GRAY',
        ],
        missingColor: 'BLUE',
        preferredInsertIndex: 6,
        expectedIndex: 8,
      },
      {
        name: 'interleaved colors A takes the preferred index after the routine option',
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
        preferredInsertIndex: 7,
        expectedIndex: 7,
      },
      {
        name: 'a red option at the end makes the yellow option fall back to the largest index with the fewest inversions',
        existingColors: ['RED', 'YELLOW', 'GRAY', 'GRAY', 'RED'],
        missingColor: 'YELLOW',
        preferredInsertIndex: 0,
        expectedIndex: 2,
      },
      {
        name: 'a missing red option takes the preferred index after the leading red options',
        existingColors: ['RED', 'RED', 'YELLOW', 'GRAY'],
        missingColor: 'RED',
        preferredInsertIndex: 2,
        expectedIndex: 2,
      },
      {
        name: 'a missing red option falls back to the largest index with the fewest inversions',
        existingColors: ['RED', 'RED', 'YELLOW', 'GRAY'],
        missingColor: 'RED',
        preferredInsertIndex: 3,
        expectedIndex: 2,
      },
      {
        name: 'an empty list gives index zero',
        existingColors: [],
        missingColor: 'YELLOW',
        preferredInsertIndex: 0,
        expectedIndex: 0,
      },
      {
        name: 'a list with only gray options and a missing red option gives index zero',
        existingColors: ['GRAY'],
        missingColor: 'RED',
        preferredInsertIndex: 0,
        expectedIndex: 0,
      },
      {
        name: 'a list with only red and gray options and a missing yellow option takes the preferred index',
        existingColors: ['RED', 'GRAY'],
        missingColor: 'YELLOW',
        preferredInsertIndex: 1,
        expectedIndex: 1,
      },
      {
        name: 'a color-sorted list takes the preferred index after the existing yellow options',
        existingColors: ['RED', 'RED', 'YELLOW', 'YELLOW', 'BLUE', 'GRAY'],
        missingColor: 'YELLOW',
        preferredInsertIndex: 4,
        expectedIndex: 4,
      },
      {
        name: 'a color-sorted list takes the preferred index for a missing blue option',
        existingColors: ['RED', 'YELLOW', 'YELLOW', 'GRAY'],
        missingColor: 'BLUE',
        preferredInsertIndex: 3,
        expectedIndex: 3,
      },
      {
        name: 'a preferred index with more inversions than the largest minimal index is not used',
        existingColors: ['RED', 'RED', 'GRAY'],
        missingColor: 'YELLOW',
        preferredInsertIndex: 0,
        expectedIndex: 2,
      },
    ];
    for (const testCase of cases) {
      expect(
        findInsertIndexByColorOrder(
          testCase.existingColors,
          testCase.missingColor,
          testCase.preferredInsertIndex,
        ),
      ).toBe(testCase.expectedIndex);
    }
  });

  it('applies several insertions in sequence', () => {
    const cases: Array<{
      name: string;
      existingColors: FieldOption['color'][];
      steps: Array<{
        missingColor: FieldOption['color'];
        preferredInsertIndex: number;
      }>;
      expectedIndices: number[];
    }> = [
      {
        name: 'interleaved colors B places middle priority, then minor priority',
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
        steps: [
          { missingColor: 'YELLOW', preferredInsertIndex: 5 },
          { missingColor: 'BLUE', preferredInsertIndex: 6 },
        ],
        expectedIndices: [5, 8],
      },
      {
        name: 'interleaved colors A places middle priority, then minor priority',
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
        steps: [
          { missingColor: 'YELLOW', preferredInsertIndex: 7 },
          { missingColor: 'BLUE', preferredInsertIndex: 8 },
        ],
        expectedIndices: [7, 32],
      },
      {
        name: 'a color-sorted list places yellow, then blue',
        existingColors: ['RED', 'RED', 'YELLOW', 'YELLOW', 'BLUE', 'GRAY'],
        steps: [
          { missingColor: 'YELLOW', preferredInsertIndex: 4 },
          { missingColor: 'BLUE', preferredInsertIndex: 5 },
        ],
        expectedIndices: [4, 5],
      },
    ];
    for (const testCase of cases) {
      const colors = [...testCase.existingColors];
      const actualIndices = testCase.steps.map(
        ({ missingColor, preferredInsertIndex }) => {
          const index = findInsertIndexByColorOrder(
            colors,
            missingColor,
            preferredInsertIndex,
          );
          colors.splice(index, 0, missingColor);
          return index;
        },
      );
      expect(actualIndices).toEqual(testCase.expectedIndices);
    }
  });
});
