import {
  type StatusTransitionRecord,
  statusTransitionRecordKeyOf,
} from '../entities/StatusTransition';

export const selectNewStatusTransitions = (input: {
  existing: StatusTransitionRecord[];
  fetched: StatusTransitionRecord[];
}): StatusTransitionRecord[] => {
  const knownKeys = new Set(input.existing.map(statusTransitionRecordKeyOf));
  const selected: StatusTransitionRecord[] = [];
  for (const record of input.fetched) {
    const key = statusTransitionRecordKeyOf(record);
    if (knownKeys.has(key)) {
      continue;
    }
    knownKeys.add(key);
    selected.push(record);
  }
  return selected;
};
