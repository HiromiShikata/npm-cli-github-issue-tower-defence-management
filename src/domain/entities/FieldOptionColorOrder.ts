import type { FieldOption } from './Project';

const FIELD_OPTION_COLOR_ORDER: readonly FieldOption['color'][] = [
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

export const findInsertIndexByColorOrder = (
  existingColors: FieldOption['color'][],
  missingColor: FieldOption['color'],
): number => {
  const missingColorRank = fieldOptionColorRank(missingColor);
  let bestInsertIndex = 0;
  let bestInversionCount = Number.POSITIVE_INFINITY;
  for (
    let insertIndex = 0;
    insertIndex <= existingColors.length;
    insertIndex += 1
  ) {
    const inversionCount = existingColors.reduce(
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
    if (inversionCount <= bestInversionCount) {
      bestInsertIndex = insertIndex;
      bestInversionCount = inversionCount;
    }
  }
  return bestInsertIndex;
};
