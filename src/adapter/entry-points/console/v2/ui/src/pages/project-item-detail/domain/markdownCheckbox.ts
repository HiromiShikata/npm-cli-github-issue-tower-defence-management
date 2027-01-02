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

export const listMarkdownCheckboxLines = listCheckboxLines;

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

type CheckboxRecord = {
  lineIndex: number;
  checked: boolean;
  text: string;
};

const checkboxRecords = (source: string): CheckboxRecord[] =>
  listCheckboxLines(source).map((checkbox) => ({
    lineIndex: checkbox.lineIndex,
    checked: checkbox.checked,
    text: checkbox.rest,
  }));

const normalized = (source: string): string => source.replace(/\r\n/g, '\n');

export const mergeMarkdownCheckboxOperation = (
  serverBody: string,
  previousBody: string,
  requestedBody: string,
): string | null => {
  const server = normalized(serverBody);
  const previous = normalized(previousBody);
  const requested = normalized(requestedBody);
  if (server === requested) return serverBody;
  if (server === previous) return requestedBody;
  const previousLines = previous.split('\n');
  const requestedLines = requested.split('\n');
  if (previousLines.length !== requestedLines.length) return null;
  const previousCheckboxes = checkboxRecords(previous);
  const requestedCheckboxes = checkboxRecords(requested);
  if (previousCheckboxes.length !== requestedCheckboxes.length) return null;
  const changed: Array<{ text: string; ordinal: number; checked: boolean }> =
    [];
  const ordinalByText = new Map<string, number>();
  for (let index = 0; index < previousCheckboxes.length; index += 1) {
    const before = previousCheckboxes[index];
    const after = requestedCheckboxes[index];
    if (
      before === undefined ||
      after === undefined ||
      before.text !== after.text
    )
      return null;
    const ordinal = ordinalByText.get(before.text) ?? 0;
    ordinalByText.set(before.text, ordinal + 1);
    if (before.checked !== after.checked)
      changed.push({ text: before.text, ordinal, checked: after.checked });
  }
  const previousWithoutMarks = previousLines.map((line, index) => {
    const checkbox = previousCheckboxes.find(
      (entry) => entry.lineIndex === index,
    );
    return checkbox === undefined ? line : line.replace(/\[[ xX]\]/, '[ ]');
  });
  const requestedWithoutMarks = requestedLines.map((line, index) => {
    const checkbox = requestedCheckboxes.find(
      (entry) => entry.lineIndex === index,
    );
    return checkbox === undefined ? line : line.replace(/\[[ xX]\]/, '[ ]');
  });
  if (previousWithoutMarks.join('\n') !== requestedWithoutMarks.join('\n'))
    return null;
  const serverLines = server.split('\n');
  const serverCheckboxes = checkboxRecords(server);
  const serverOrdinals = new Map<string, number>();
  for (const change of changed) {
    let target: CheckboxRecord | undefined;
    for (const checkbox of serverCheckboxes) {
      if (checkbox.text !== change.text) continue;
      const ordinal = serverOrdinals.get(change.text) ?? 0;
      if (ordinal === change.ordinal) {
        target = checkbox;
        break;
      }
      serverOrdinals.set(change.text, ordinal + 1);
    }
    if (target === undefined) return null;
    const line = serverLines[target.lineIndex] ?? '';
    serverLines[target.lineIndex] = line.replace(
      /\[([ xX])\]/,
      `[${change.checked ? 'x' : ' '}]`,
    );
  }
  const merged = serverLines.join('\n');
  return merged === server ? serverBody : merged;
};
