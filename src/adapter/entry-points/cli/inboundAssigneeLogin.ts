export const inboundAssigneeLoginOf = (
  configDocumentManager: unknown,
): string => {
  if (
    typeof configDocumentManager !== 'string' ||
    configDocumentManager.trim() === ''
  )
    throw new Error("config key 'manager' must be a non-blank GitHub login");

  return configDocumentManager.trim();
};
