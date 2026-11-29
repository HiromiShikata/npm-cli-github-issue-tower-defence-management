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

const colorRank = (color: FieldOption['color']): number =>
  FIELD_OPTION_COLOR_ORDER.indexOf(color);

export const sortFieldOptionsByColor = <
  T extends { color: FieldOption['color'] },
>(
  options: T[],
): T[] =>
  [...options].sort(
    (left, right) => colorRank(left.color) - colorRank(right.color),
  );
