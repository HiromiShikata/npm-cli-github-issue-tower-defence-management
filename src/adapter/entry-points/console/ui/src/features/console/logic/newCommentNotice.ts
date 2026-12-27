export const newCommentCountSinceBaseline = (
  baselineCount: number | null,
  commentCount: number,
): number =>
  baselineCount === null ? 0 : Math.max(0, commentCount - baselineCount);
