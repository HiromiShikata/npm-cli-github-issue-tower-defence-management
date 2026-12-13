import {
  createHarness,
  parameters,
} from './StartPreparationUseCase.awExitCodeBehaviour.test';

describe('StartPreparationUseCase.run launched worker count', () => {
  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it.each([
    { candidateCount: 0, exitCodes: [], expectedLaunchedWorkerCount: 0 },
    { candidateCount: 1, exitCodes: [0], expectedLaunchedWorkerCount: 1 },
    { candidateCount: 2, exitCodes: [0, 1], expectedLaunchedWorkerCount: 1 },
    { candidateCount: 2, exitCodes: [0, 0], expectedLaunchedWorkerCount: 2 },
    {
      candidateCount: 1,
      exitCodes: [1],
      expectedLaunchedWorkerCount: 0,
      restrictCandidatesToOne: true,
    },
  ])(
    'reports $expectedLaunchedWorkerCount launched workers for $candidateCount candidates with exits $exitCodes',
    async ({
      candidateCount,
      exitCodes,
      expectedLaunchedWorkerCount,
      restrictCandidatesToOne,
    }) => {
      const harness = createHarness(exitCodes);
      if (candidateCount === 0) {
        harness.issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
      }
      if (restrictCandidatesToOne) {
        const project = await harness.projectRepository.getByUrl(
          parameters.projectUrl,
        );
        const storyObjectMap =
          await harness.issueRepository.getStoryObjectMap(project);
        for (const storyObject of storyObjectMap.values()) {
          storyObject.issues = storyObject.issues.slice(0, 1);
        }
      }

      const result = await harness.useCase.run({
        ...parameters,
        maximumPreparingIssuesCount: candidateCount,
      });

      expect(result).toEqual(
        expect.objectContaining({
          launchedWorkerCount: expectedLaunchedWorkerCount,
        }),
      );
    },
  );
});
