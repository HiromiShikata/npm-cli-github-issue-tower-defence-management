export const NEW_TASK_RESERVATION_WINDOW_MS = 600000;

export const recentNewTaskReservations = (
  reservations: string[],
  nowIso: string,
): string[] => {
  const cutoff = Date.parse(nowIso) - NEW_TASK_RESERVATION_WINDOW_MS;
  return reservations.filter(
    (reservationIso) => Date.parse(reservationIso) > cutoff,
  );
};

export const reserveNewTaskSlot = (
  reservations: string[],
  nowIso: string,
  maximum: number,
): { reserved: boolean; reservations: string[] } => {
  const recent = recentNewTaskReservations(reservations, nowIso);
  if (recent.length >= maximum)
    return { reserved: false, reservations: recent };
  return { reserved: true, reservations: [...recent, nowIso] };
};

export const releaseNewTaskSlot = (
  reservations: string[],
  reservationIso: string,
): string[] => {
  const index = reservations.lastIndexOf(reservationIso);
  if (index < 0) return reservations;
  return [...reservations.slice(0, index), ...reservations.slice(index + 1)];
};

export const newTaskCapWaitMilliseconds = (
  reservations: string[],
  nowIso: string,
  maximum: number,
): number => {
  const now = Date.parse(nowIso);
  const recent = recentNewTaskReservations(reservations, nowIso).sort(
    (left, right) => Date.parse(left) - Date.parse(right),
  );
  if (recent.length < maximum) return 0;
  return Math.max(
    0,
    Date.parse(recent[recent.length - maximum]) +
      NEW_TASK_RESERVATION_WINDOW_MS -
      now,
  );
};
