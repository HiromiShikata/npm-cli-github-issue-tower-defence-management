export const moveFieldOption = <T extends { id: string }>(
  options: readonly T[],
  optionId: string,
  direction: 'up' | 'down',
  targetOptionId?: string,
): T[] | null => {
  const index = options.findIndex((option) => option.id === optionId);
  const targetIndex =
    targetOptionId === undefined
      ? index + (direction === 'up' ? -1 : 1)
      : options.findIndex((option) => option.id === targetOptionId);
  if (index < 0 || targetIndex < 0 || targetIndex >= options.length) {
    return null;
  }
  const moved = [...options];
  const [option] = moved.splice(index, 1);
  const adjustedTargetIndex = targetIndex - (targetIndex > index ? 1 : 0);
  const insertionIndex =
    targetOptionId === undefined
      ? targetIndex
      : direction === 'up'
        ? adjustedTargetIndex
        : adjustedTargetIndex + 1;
  moved.splice(insertionIndex, 0, option);
  return moved;
};
