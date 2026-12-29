export const inboundDigestIssueTitleOf = (dateKey: string): string =>
  `連絡の記録（宛先なし） ${dateKey}`;

export const isInboundDigestIssueTitle = (title: string): boolean =>
  title.startsWith('連絡の記録（宛先なし） ');

export const inboundDigestIssueBody =
  '受信メッセージのトリアージで記録・一致するタスクなしと判断されたものを、参照用に集約します。返信や対応は不要です。';
