import { GraphqlProjectInboundIssueCycleSnapshot } from '../../repositories/GraphqlProjectInboundIssueCycleSnapshot';
const { cycleSnapshotOf } = jest.requireActual<{
  cycleSnapshotOf: (
    projectUrl: string,
  ) => GraphqlProjectInboundIssueCycleSnapshot;
}>('./inboundOperations');

const cycleSnapshotCases = [
  {
    name: 'returns the same snapshot for repeated calls with one project URL',
    projectUrls: [
      'https://github.com/orgs/example/projects/1',
      'https://github.com/orgs/example/projects/1',
    ],
    snapshotsAreIdentical: true,
  },
  {
    name: 'returns different snapshots for different project URLs',
    projectUrls: [
      'https://github.com/orgs/example/projects/1',
      'https://github.com/orgs/example/projects/2',
    ],
    snapshotsAreIdentical: false,
  },
] as const;

describe('cycleSnapshotOf', () => {
  test.each(cycleSnapshotCases)(
    '$name',
    ({ projectUrls, snapshotsAreIdentical }) => {
      const snapshots = projectUrls.map((projectUrl) =>
        cycleSnapshotOf(projectUrl),
      );

      expect(snapshots[0]).toBeInstanceOf(
        GraphqlProjectInboundIssueCycleSnapshot,
      );
      expect(snapshots[1]).toBeInstanceOf(
        GraphqlProjectInboundIssueCycleSnapshot,
      );
      if (snapshotsAreIdentical) {
        expect(snapshots[0]).toBe(snapshots[1]);
      } else {
        expect(snapshots[0]).not.toBe(snapshots[1]);
      }
    },
  );
});
