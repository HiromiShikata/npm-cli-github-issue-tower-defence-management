export const buildConsoleOperationMarker = (
  actionId: string,
  stepKey: string,
): string => `<!-- tdpm-operation: ${actionId}/${stepKey} -->`;

export const stripConsoleOperationMarker = (body: string): string =>
  body.replace(/(?:^|\n)<!-- tdpm-operation: [^\n]* -->$/, '');
