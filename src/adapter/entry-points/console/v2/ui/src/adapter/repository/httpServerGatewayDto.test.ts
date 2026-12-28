import { describe, expect, it } from 'vitest';
import { httpServerSnapshotBodySchema } from './httpServerGatewayDto';

const snapshotPayload = {
  latestRevision: 7,
  project: {
    pjcode: 'project-a',
    name: 'Project A',
    githubProjectUrl: 'https://github.com/example/project-a',
  },
  stories: [],
  projectItems: [],
};

describe('httpServerSnapshotBodySchema generatedAt', () => {
  it.each([
    {
      payload: {
        ...snapshotPayload,
        generatedAt: '2026-12-27T10:00:00.000Z',
      },
      expected: '2026-12-27T10:00:00.000Z',
    },
    { payload: snapshotPayload, expected: undefined },
  ])(
    'parses generatedAt when present and accepts its absence',
    ({ payload, expected }) => {
      const result = httpServerSnapshotBodySchema.safeParse(payload);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.generatedAt).toBe(expected);
      }
    },
  );
});
