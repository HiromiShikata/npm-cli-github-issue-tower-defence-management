export const chatSpaceRecordedInTaskBody = (
  taskBody: string,
  chatSpaceName: string,
): boolean => {
  const escapedChatSpaceName = chatSpaceName.replace(
    /[.*+?^${}()|[\]\\]/g,
    '\\$&',
  );
  return new RegExp(
    `(?<![A-Za-z0-9_-])${escapedChatSpaceName}(?![A-Za-z0-9_-])`,
  ).test(taskBody);
};
