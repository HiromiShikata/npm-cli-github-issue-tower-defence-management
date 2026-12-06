export type ConsoleActionErrorWithActionIds = {
  actionIds?: string[];
};

export const removeDeliveredActionFromErrors = <
  T extends ConsoleActionErrorWithActionIds,
>(
  errors: T[],
  deliveredActionId: string,
): T[] => {
  if (!errors.some((e) => e.actionIds?.includes(deliveredActionId) === true)) {
    return errors;
  }
  return errors.flatMap((e): T[] => {
    if (e.actionIds?.includes(deliveredActionId) !== true) return [e];
    const remaining = e.actionIds.filter((id) => id !== deliveredActionId);
    return remaining.length === 0 ? [] : [{ ...e, actionIds: remaining }];
  });
};
