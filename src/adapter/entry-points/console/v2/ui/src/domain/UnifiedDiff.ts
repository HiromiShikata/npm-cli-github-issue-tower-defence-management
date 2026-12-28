export type DiffRowKind = 'hunk' | 'add' | 'del' | 'ctx';

export type DiffRow = {
  kind: DiffRowKind;
  text: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
};

const hunkHeader = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export const parseUnifiedDiff = (patch: string | null): DiffRow[] => {
  if (!patch) return [];
  let oldLineNumber = 0;
  let newLineNumber = 0;
  let inHunk = false;
  const rows: DiffRow[] = [];
  for (const text of patch.split(/\\n|\n/)) {
    const hunk = hunkHeader.exec(text);
    if (hunk) {
      oldLineNumber = Number(hunk[1]);
      newLineNumber = Number(hunk[2]);
      inHunk = true;
      rows.push({
        kind: 'hunk',
        text,
        oldLineNumber: null,
        newLineNumber: null,
      });
      continue;
    }
    if (!inHunk || text === '\\ No newline at end of file') continue;
    const prefix = text[0];
    const kind = prefix === '+' ? 'add' : prefix === '-' ? 'del' : 'ctx';
    const row = {
      kind,
      text: kind === 'add' || kind === 'del' ? text.slice(1) : text,
      oldLineNumber: kind === 'add' ? null : oldLineNumber,
      newLineNumber: kind === 'del' ? null : newLineNumber,
    } satisfies DiffRow;
    rows.push(row);
    if (kind !== 'add') oldLineNumber += 1;
    if (kind !== 'del') newLineNumber += 1;
  }
  return rows;
};

export const reviewCommentTargetOf = (
  row: DiffRow,
): { line: number; side: 'LEFT' | 'RIGHT' } | null => {
  if (row.kind === 'del' && row.oldLineNumber !== null)
    return { line: row.oldLineNumber, side: 'LEFT' };
  if (row.kind !== 'hunk' && row.newLineNumber !== null)
    return { line: row.newLineNumber, side: 'RIGHT' };
  return null;
};
