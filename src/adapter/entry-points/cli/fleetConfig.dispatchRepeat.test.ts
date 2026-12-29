import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadWorkerLaunchDispatchRepeatIntervalSeconds } from './fleetConfig';
import { loadWorkerLaunchFleetConfig } from './fleetConfig';

const KEY_LEAF_NAME = 'dispatchRepeatIntervalSeconds';

type FleetConfigCase = {
  name: string;
  fileContent: string | null;
  expected: { value: number } | { errorMessage: unknown };
};

const cases: FleetConfigCase[] = [
  {
    name: 'file absent',
    fileContent: null,
    expected: { value: 60 },
  },
  {
    name: 'section and key absent',
    fileContent: 'silentNotificationEnabled: true\n',
    expected: { value: 60 },
  },
  {
    name: 'section present without the key',
    fileContent: 'workerLaunch: {}\n',
    expected: { value: 60 },
  },
  {
    name: 'key set to 60',
    fileContent: `workerLaunch:\n  ${KEY_LEAF_NAME}: 60\n`,
    expected: { value: 60 },
  },
  {
    name: 'key set to 30',
    fileContent: `workerLaunch:\n  ${KEY_LEAF_NAME}: 30\n`,
    expected: { value: 30 },
  },
  {
    name: 'key set to 0',
    fileContent: `workerLaunch:\n  ${KEY_LEAF_NAME}: 0\n`,
    expected: { errorMessage: expect.stringContaining(KEY_LEAF_NAME) },
  },
  {
    name: 'key set to -1',
    fileContent: `workerLaunch:\n  ${KEY_LEAF_NAME}: -1\n`,
    expected: { errorMessage: expect.stringContaining(KEY_LEAF_NAME) },
  },
  {
    name: 'key set to 1.5',
    fileContent: `workerLaunch:\n  ${KEY_LEAF_NAME}: 1.5\n`,
    expected: { errorMessage: expect.stringContaining(KEY_LEAF_NAME) },
  },
  {
    name: 'key set to a non-numeric string',
    fileContent: `workerLaunch:\n  ${KEY_LEAF_NAME}: abc\n`,
    expected: { errorMessage: expect.stringContaining(KEY_LEAF_NAME) },
  },
];

describe('loadWorkerLaunchDispatchRepeatIntervalSeconds', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-config-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns the configured interval, defaults to 60 when the file or key is absent, and rejects values that are not a positive integer naming the key', () => {
    const outcomes = cases.map((testCase, caseIndex) => {
      const filePath = path.join(tempDir, `case-${caseIndex}.yaml`);
      if (testCase.fileContent !== null) {
        fs.writeFileSync(filePath, testCase.fileContent, 'utf8');
      }
      try {
        return {
          name: testCase.name,
          value: loadWorkerLaunchDispatchRepeatIntervalSeconds(filePath),
        };
      } catch (error) {
        return {
          name: testCase.name,
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      }
    });

    expect(outcomes).toEqual(
      cases.map((testCase) => ({ name: testCase.name, ...testCase.expected })),
    );
  });
});

describe('loadWorkerLaunchFleetConfig', () => {
  it('uses the configured launch record directory for both fleet dependencies', () => {
    const config = loadWorkerLaunchFleetConfig(null);

    expect(config.workerLaunchRecordDirectoryPath).toBe(
      expect.stringContaining('worker-launches'),
    );
  });
});
