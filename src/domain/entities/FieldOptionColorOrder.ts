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

export const sortFieldOptionsByColor = (
  options: FieldOption[],
): FieldOption[] =>
  [...options].sort(
    (left, right) => colorRank(left.color) - colorRank(right.color),
  );
