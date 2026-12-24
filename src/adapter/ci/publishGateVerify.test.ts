import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const repositoryRoot = path.resolve(__dirname, '..', '..', '..');
const gateScriptAbsolutePath = path.join(
  repositoryRoot,
  'scripts',
  'publishGateVerify.sh',
);

type WorkflowRunFixture = {
  readonly id: number;
  readonly run_started_at: string;
  readonly status: string;
  readonly conclusion: string | null;
};

type GateCase = {
  readonly name: string;
  readonly testRuns: readonly WorkflowRunFixture[];
  readonly offlineRuns: readonly WorkflowRunFixture[];
  readonly expectedReleasable: 'true' | 'false';
  readonly expectedNotice?: string;
  readonly ghFailsOnFirstCall?: boolean;
  readonly expectedRequestFiles?: readonly string[];
  readonly expectedExitStatus: number;
};

type GateScriptResult = {
  readonly exitStatus: number | null;
  readonly output: string;
  readonly stepOutput: string;
  readonly requests: string[];
};

const fakeGitHubCliSource = `#!/usr/bin/env bash
set -euo pipefail
requestLine=$(printf '%s ' "$@" | tr '\\n' ' ')
printf '%s\\n' "\${requestLine}" >> "\${FAKE_GH_DIRECTORY}/requests.log"
callIndex=$(cat "\${FAKE_GH_DIRECTORY}/call-index")
echo $((callIndex + 1)) > "\${FAKE_GH_DIRECTORY}/call-index"
if [ "\${FAKE_GH_FAIL_ON_CALL:-}" = "\${callIndex}" ]; then
  exit 1
fi
responseFile="\${FAKE_GH_DIRECTORY}/response-\${callIndex}.json"
if [ ! -f "\${responseFile}" ]; then
  exit 70
fi
jq -c . "\${responseFile}"
`;

const runGateScript = (gateCase: GateCase): GateScriptResult => {
  const fakeDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'publish-gate-verify-'),
  );
  const fakeGitHubCliPath = path.join(fakeDirectory, 'gh');
  const outputPath = path.join(fakeDirectory, 'github-output');
  fs.writeFileSync(fakeGitHubCliPath, fakeGitHubCliSource, { mode: 0o755 });
  fs.writeFileSync(path.join(fakeDirectory, 'call-index'), '1\n');
  fs.writeFileSync(path.join(fakeDirectory, 'requests.log'), '');
  fs.writeFileSync(outputPath, '');
  fs.writeFileSync(
    path.join(fakeDirectory, 'response-1.json'),
    JSON.stringify({ workflow_runs: gateCase.testRuns }),
  );
  fs.writeFileSync(
    path.join(fakeDirectory, 'response-2.json'),
    JSON.stringify({ workflow_runs: gateCase.offlineRuns }),
  );

  const completed = spawnSync(gateScriptAbsolutePath, [], {
    encoding: 'utf8',
    env: {
      PATH: `${fakeDirectory}:${process.env['PATH'] ?? ''}`,
      FAKE_GH_DIRECTORY: fakeDirectory,
      FAKE_GH_FAIL_ON_CALL: gateCase.ghFailsOnFirstCall ? '1' : '',
      GITHUB_REPOSITORY:
        'HiromiShikata/npm-cli-github-issue-tower-defence-management',
      VERIFIED_COMMIT_SHA: '4f188f506ee020addfc91e60a9df22fb77c2225f',
      GITHUB_OUTPUT: outputPath,
    },
  });

  const result = {
    exitStatus: completed.status,
    output: `${completed.stdout}${completed.stderr}`,
    stepOutput: fs.readFileSync(outputPath, 'utf8'),
    requests: fs
      .readFileSync(path.join(fakeDirectory, 'requests.log'), 'utf8')
      .split('\n')
      .filter((line) => line.length > 0),
  };
  fs.rmSync(fakeDirectory, { recursive: true, force: true });
  return result;
};

const workflowRun = (
  overrides: Partial<WorkflowRunFixture>,
): WorkflowRunFixture => ({
  id: 1,
  run_started_at: '2026-07-29T09:28:29Z',
  status: 'completed',
  conclusion: 'success',
  ...overrides,
});

const publishGateCases: readonly GateCase[] = [
  {
    name: 'publishes when both workflows succeed',
    testRuns: [workflowRun({})],
    offlineRuns: [workflowRun({})],
    expectedReleasable: 'true',
    expectedExitStatus: 0,
  },
  {
    name: 'skips when the offline workflow fails',
    testRuns: [workflowRun({})],
    offlineRuns: [workflowRun({ conclusion: 'failure' })],
    expectedReleasable: 'false',
    expectedExitStatus: 0,
  },
  {
    name: 'skips with a pending notice when the offline workflow is in progress',
    testRuns: [workflowRun({})],
    offlineRuns: [workflowRun({ status: 'in_progress', conclusion: null })],
    expectedReleasable: 'false',
    expectedNotice: 'console-ui-offline.yml outcome pending',
    expectedExitStatus: 0,
  },
  {
    name: 'skips when the offline workflow is absent',
    testRuns: [workflowRun({})],
    offlineRuns: [],
    expectedReleasable: 'false',
    expectedExitStatus: 0,
  },
  {
    name: 'skips when the test workflow fails',
    testRuns: [workflowRun({ conclusion: 'failure' })],
    offlineRuns: [workflowRun({})],
    expectedReleasable: 'false',
    expectedExitStatus: 0,
  },
  {
    name: 'skips when the test workflow is in progress',
    testRuns: [workflowRun({ status: 'in_progress', conclusion: null })],
    offlineRuns: [workflowRun({})],
    expectedReleasable: 'false',
    expectedExitStatus: 0,
  },
  {
    name: 'requests both workflow files for the verified commit',
    testRuns: [workflowRun({})],
    offlineRuns: [workflowRun({})],
    expectedReleasable: 'true',
    expectedRequestFiles: ['test.yml', 'console-ui-offline.yml'],
    expectedExitStatus: 0,
  },
  {
    name: 'fails without writing output when gh fails on the first call',
    testRuns: [workflowRun({})],
    offlineRuns: [workflowRun({})],
    expectedReleasable: 'false',
    ghFailsOnFirstCall: true,
    expectedExitStatus: 1,
  },
];

describe('publish gate verification script', () => {
  it('handles every workflow outcome and GitHub API failure', () => {
    publishGateCases.forEach((gateCase) => {
      const result = runGateScript(gateCase);

      expect(result.exitStatus).toBe(gateCase.expectedExitStatus);
      if (gateCase.ghFailsOnFirstCall) {
        expect(result.stepOutput).not.toContain('releasable=');
      } else {
        expect(result.stepOutput).toContain(
          `releasable=${gateCase.expectedReleasable}`,
        );
        if (gateCase.expectedNotice) {
          expect(result.output).toContain(gateCase.expectedNotice);
        }
      }
      if (gateCase.expectedRequestFiles) {
        expect(result.requests).toHaveLength(2);
        gateCase.expectedRequestFiles.forEach((workflowFile, index) => {
          expect(result.requests[index]).toContain(
            `actions/workflows/${workflowFile}/runs?head_sha=4f188f506ee020addfc91e60a9df22fb77c2225f&per_page=100`,
          );
        });
      }
    });
  });
});
