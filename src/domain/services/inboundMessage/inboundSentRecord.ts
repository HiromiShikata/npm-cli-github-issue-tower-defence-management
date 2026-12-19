const markdownTableCellsOf = (text: string): string[][] =>
  text
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('|'))
    .map((line) => line.split('|').map((cell) => cell.trim()));

export const hasSentRecordOfConversation = (
  text: string,
  conversationId: string,
): boolean => {
  const rows = markdownTableCellsOf(text);
  const hasThreadRow = rows.some(
    (cells) => cells[1] === 'スレッド' && cells[2] === conversationId,
  );
  const hasSentRow = rows.some(
    (cells) =>
      cells[1] === '送信' && /\b[0-9a-f]{16}\b/.test(cells.slice(2).join('|')),
  );
  return hasThreadRow && hasSentRow;
};
