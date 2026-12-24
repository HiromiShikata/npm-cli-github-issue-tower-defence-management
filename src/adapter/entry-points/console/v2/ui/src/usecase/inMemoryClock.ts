import type { Clock } from './adapter-interface/clock';
export const createInMemoryClock = (
  initial = new Date('2026-12-24T00:00:00Z'),
): Clock & {
  advanceBy: (milliseconds: number) => void;
  set: (value: Date) => void;
} => {
  let current = new Date(initial);
  return {
    now: () => new Date(current),
    advanceBy: (milliseconds) => {
      current = new Date(current.getTime() + milliseconds);
    },
    set: (value) => {
      current = new Date(value);
    },
  };
};
