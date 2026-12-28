const FENCE_OPEN_PATTERN = /^(`{3,}|~{3,})/;
const CHECKBOX_LINE_PATTERN = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](.*)$/;

export type MarkdownCheckboxLine = {
  lineIndex: number;
  prefix: string;
  checked: boolean;
  rest: string;
  carriageReturn: string;
};

export const fenceMarkerOf = (line: string): string | null => {
  const match = FENCE_OPEN_PATTERN.exec(line.trim());
  return match === null ? null : match[1];
};

export const parseMarkdownCheckboxLine = (
  line: string,
): { checked: boolean; text: string } | null => {
  const match = CHECKBOX_LINE_PATTERN.exec(line);
  if (match === null) return null;
  return { checked: match[2].toLowerCase() === 'x', text: match[3] };
};

const listCheckboxLines = (source: string): MarkdownCheckboxLine[] => {
  const lines = source.split('\n');
  const checkboxes: MarkdownCheckboxLine[] = [];
  let fenceMarker: string | null = null;
  lines.forEach((line, lineIndex) => {
    const carriageReturn = line.endsWith('\r') ? '\r' : '';
    const content = carriageReturn === '' ? line : line.slice(0, -1);
    if (fenceMarker !== null) {
      if (content.trim().startsWith(fenceMarker)) fenceMarker = null;
      return;
    }
    const openedFence = fenceMarkerOf(content);
    if (openedFence !== null) {
      fenceMarker = openedFence;
      return;
    }
    const match = CHECKBOX_LINE_PATTERN.exec(content);
    if (match === null) return;
    checkboxes.push({
      lineIndex,
      prefix: match[1],
      checked: match[2].toLowerCase() === 'x',
      rest: match[3],
      carriageReturn,
    });
  });
  return checkboxes;
};

const checkboxAt = (
  source: string,
  checkboxIndex: number,
): MarkdownCheckboxLine => {
  if (!Number.isInteger(checkboxIndex) || checkboxIndex < 0) {
    throw new Error(
      `checkboxIndex must be a non-negative integer: ${checkboxIndex}`,
    );
  }
  const checkboxes = listCheckboxLines(source);
  const checkbox = checkboxes[checkboxIndex];
  if (checkbox === undefined) {
    throw new Error(
      `checkboxIndex ${checkboxIndex} is out of range: found ${checkboxes.length} checkbox(es)`,
    );
  }
  return checkbox;
};

export const countMarkdownCheckboxes = (source: string): number =>
  listCheckboxLines(source).length;

export const isMarkdownCheckboxChecked = (
  source: string,
  checkboxIndex: number,
): boolean => checkboxAt(source, checkboxIndex).checked;

export const toggleMarkdownCheckbox = (
  source: string,
  checkboxIndex: number,
): string => {
  const checkbox = checkboxAt(source, checkboxIndex);
  const lines = source.split('\n');
  const marker = checkbox.checked ? ' ' : 'x';
  lines[checkbox.lineIndex] =
    `${checkbox.prefix}[${marker}]${checkbox.rest}${checkbox.carriageReturn}`;
  return lines.join('\n');
};
