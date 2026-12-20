import type { FieldOption } from './Project';

export const FIELD_OPTION_COLOR_ORDER: readonly FieldOption['color'][] = [
  'RED',
  'YELLOW',
  'BLUE',
  'GREEN',
  'ORANGE',
  'PINK',
  'PURPLE',
  'GRAY',
];

export const fieldOptionColorRank = (color: FieldOption['color']): number =>
  FIELD_OPTION_COLOR_ORDER.indexOf(color);

export const sortFieldOptionsByColor = <
  T extends { color: FieldOption['color'] },
>(
  options: T[],
): T[] =>
  [...options].sort(
    (left, right) =>
      fieldOptionColorRank(left.color) - fieldOptionColorRank(right.color),
  );

const countColorOrderInversions = (
  existingColors: FieldOption['color'][],
  missingColorRank: number,
  insertIndex: number,
): number =>
  existingColors.reduce(
    (count, existingColor, existingIndex) =>
      count +
      (existingIndex < insertIndex &&
      fieldOptionColorRank(existingColor) > missingColorRank
        ? 1
        : 0) +
      (existingIndex >= insertIndex &&
      fieldOptionColorRank(existingColor) < missingColorRank
        ? 1
        : 0),
    0,
  );

export const findInsertIndexByColorOrder = (
  existingColors: FieldOption['color'][],
  missingColor: FieldOption['color'],
  preferredInsertIndex: number,
): number => {
  const missingColorRank = fieldOptionColorRank(missingColor);
  const inversionCounts = Array.from(
    { length: existingColors.length + 1 },
    (_, insertIndex) =>
      countColorOrderInversions(existingColors, missingColorRank, insertIndex),
  );
  const minimumInversionCount = Math.min(...inversionCounts);
  if (inversionCounts[preferredInsertIndex] === minimumInversionCount) {
    return preferredInsertIndex;
  }
  return inversionCounts.lastIndexOf(minimumInversionCount);
};
