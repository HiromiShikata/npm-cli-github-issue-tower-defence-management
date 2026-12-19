export const INBOUND_NOTICE_BATCH_LABEL = 'inbound-notice-batch';

export const inboundNoticeBatchHourStartOf = (now: Date): Date =>
  new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      now.getUTCHours(),
    ),
  );

export const inboundNoticeBatchTitleOf = (hourStart: Date): string =>
  `自動の通知の確認 ${hourStart.getUTCFullYear().toString().padStart(4, '0')}-${(hourStart.getUTCMonth() + 1).toString().padStart(2, '0')}-${hourStart.getUTCDate().toString().padStart(2, '0')} ${hourStart.getUTCHours().toString().padStart(2, '0')}:00 UTC`;

export const inboundNoticeBatchWindowEndOf = (title: string): Date | null => {
  const match =
    /^自動の通知の確認 (\d{4})-(\d{2})-(\d{2}) (\d{2}):00 UTC$/.exec(title);
  if (match === null) return null;
  const [, year, month, day, hour] = match;
  const hourStart = new Date(
    Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour)),
  );
  if (
    hourStart.getUTCFullYear() !== Number(year) ||
    hourStart.getUTCMonth() !== Number(month) - 1 ||
    hourStart.getUTCDate() !== Number(day) ||
    hourStart.getUTCHours() !== Number(hour)
  )
    return null;
  return new Date(hourStart.getTime() + 60 * 60 * 1000);
};

export const inboundNoticeBatchBodyOf = `## ゴール
この issue に記録された各自動通知について、通知ごとに個別のタスクとして届いた場合と同じ判断と対応を終えた状態です。
完了条件: 各通知の判定、行った対応、根拠がこの issue のコメントに記録されていること。
スコープ: 始点は記録された各通知、終点は全通知の対応とこの issue のクローズ。
記録はその時刻の間に追加され、時刻が終わった後に 1 回だけ起動されます。`;
