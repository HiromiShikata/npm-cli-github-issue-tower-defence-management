export type RejectedOperationCountState =
  | { kind: 'counted'; count: number }
  | { kind: 'unavailable'; message: string; count?: never };

export const counted = (count: number): RejectedOperationCountState => ({
  kind: 'counted',
  count,
});

export const unavailable = (error: unknown): RejectedOperationCountState => ({
  kind: 'unavailable',
  message: error instanceof Error ? error.message : String(error),
});
