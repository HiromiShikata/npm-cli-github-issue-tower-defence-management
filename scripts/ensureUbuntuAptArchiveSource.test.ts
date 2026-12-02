import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const scriptPath = path.resolve(__dirname, 'ensureUbuntuAptArchiveSource.sh');

const archiveSourceFileName = 'ubuntu-archive-fallback.sources';

const expectedAmd64Sources = [
  'Types: deb',
  'URIs: http://archive.ubuntu.com/ubuntu/',
  'Suites: noble noble-updates noble-backports',
  'Components: main restricted universe multiverse',
  'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
  '',
  'Types: deb',
  'URIs: http://security.ubuntu.com/ubuntu/',
  'Suites: noble-security',
  'Components: main restricted universe multiverse',
  'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
  '',
].join('\n');

const expectedArm64Sources = [
  'Types: deb',
  'URIs: http://ports.ubuntu.com/ubuntu-ports/',
  'Suites: noble noble-updates noble-backports',
  'Components: main restricted universe multiverse',
  'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
  '',
  'Types: deb',
  'URIs: http://ports.ubuntu.com/ubuntu-ports/',
  'Suites: noble-security',
  'Components: main restricted universe multiverse',
  'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
  '',
].join('\n');

type Scenario = {
  readonly description: string;
  readonly ubuntuArchiveVisibleInitially: boolean;
  readonly repairMakesUbuntuArchiveVisible: boolean;
  readonly architecture: string;
  readonly expectedExitStatus: number;
  readonly expectedWarning: boolean;
  readonly expectedSourceFileContent: string | null;
  readonly osReleaseContent?: string;
};

const scenarios: ReadonlyArray<Scenario> = [
  {
    description:
      'Ubuntu archive already configured: exits 0 and writes nothing',
    ubuntuArchiveVisibleInitially: true,
    repairMakesUbuntuArchiveVisible: false,
    architecture: 'amd64',
    expectedExitStatus: 0,
    expectedWarning: false,
    expectedSourceFileContent: null,
  },
  {
    description:
      'Ubuntu archive missing, repair succeeds on amd64: writes the archive source and exits 0 with a warning',
    ubuntuArchiveVisibleInitially: false,
    repairMakesUbuntuArchiveVisible: true,
    architecture: 'amd64',
    expectedExitStatus: 0,
    expectedWarning: true,
    expectedSourceFileContent: expectedAmd64Sources,
  },
  {
    description:
      'Ubuntu archive missing, repair succeeds on arm64: writes the ports source and exits 0 with a warning',
    ubuntuArchiveVisibleInitially: false,
    repairMakesUbuntuArchiveVisible: true,
    architecture: 'arm64',
    expectedExitStatus: 0,
    expectedWarning: true,
    expectedSourceFileContent: expectedArm64Sources,
  },
  {
    description:
      'Ubuntu archive still missing after repair: exits non-zero with an error',
    ubuntuArchiveVisibleInitially: false,
    repairMakesUbuntuArchiveVisible: false,
    architecture: 'amd64',
    expectedExitStatus: 1,
    expectedWarning: true,
    expectedSourceFileContent: expectedAmd64Sources,
  },
  {
    description:
      'os-release without VERSION_CODENAME: exits non-zero with an error and writes no source file',
    ubuntuArchiveVisibleInitially: false,
    repairMakesUbuntuArchiveVisible: true,
    architecture: 'amd64',
    osReleaseContent: 'ID=ubuntu\n',
    expectedExitStatus: 1,
    expectedWarning: true,
    expectedSourceFileContent: null,
  },
];

const writeStub = (stubDirectory: string, name: string, body: string): void => {
  fs.writeFileSync(
    path.join(stubDirectory, name),
    `#!/usr/bin/env bash\n${body}\n`,
    {
      mode: 0o755,
    },
  );
};

type Fixture = {
  readonly environment: NodeJS.ProcessEnv;
  readonly sourcesDirectory: string;
};

const createFixture = (scenario: Scenario): Fixture => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ensure-ubuntu-apt-'));
  const stubDirectory = path.join(root, 'stubs');
  const stateDirectory = path.join(root, 'state');
  const sourcesDirectory = path.join(root, 'sources.list.d');
  fs.mkdirSync(stubDirectory);
  fs.mkdirSync(stateDirectory);
  fs.mkdirSync(sourcesDirectory);

  const osReleaseFile = path.join(root, 'os-release');
  fs.writeFileSync(
    osReleaseFile,
    scenario.osReleaseContent ?? 'ID=ubuntu\nVERSION_CODENAME=noble\n',
  );

  writeStub(stubDirectory, 'sudo', 'exec "$@"');
  writeStub(
    stubDirectory,
    'apt-get',
    [
      'echo "apt-get $*" >> "$STUB_STATE/apt-get.log"',
      'if [ "$1" = "update" ] && [ -e "$STUB_STATE/repair-works" ] && [ -n "$(ls -A "$STUB_SOURCES_DIRECTORY")" ]; then',
      '  touch "$STUB_STATE/ubuntu-archive-visible"',
      'fi',
    ].join('\n'),
  );
  writeStub(
    stubDirectory,
    'apt-cache',
    [
      'if [ -e "$STUB_STATE/ubuntu-archive-visible" ]; then',
      '  echo " 500 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 Packages"',
      '  echo "     release v=24.04,o=Ubuntu,a=noble,n=noble,l=Ubuntu,c=main,b=amd64"',
      'fi',
      'echo " 100 https://packages.microsoft.com/repos/azure-cli noble/main amd64 Packages"',
      'echo "     release o=microsoft,a=noble,n=noble,c=main,b=amd64"',
    ].join('\n'),
  );
  writeStub(
    stubDirectory,
    'dpkg',
    'if [ "$1" = "--print-architecture" ]; then echo "$STUB_ARCHITECTURE"; fi',
  );

  const stateFile = (name: string): string => path.join(stateDirectory, name);
  if (scenario.ubuntuArchiveVisibleInitially) {
    fs.writeFileSync(stateFile('ubuntu-archive-visible'), '');
  }
  if (scenario.repairMakesUbuntuArchiveVisible) {
    fs.writeFileSync(stateFile('repair-works'), '');
  }

  return {
    sourcesDirectory,
    environment: {
      PATH: `${stubDirectory}:${process.env.PATH ?? ''}`,
      STUB_STATE: stateDirectory,
      STUB_SOURCES_DIRECTORY: sourcesDirectory,
      STUB_ARCHITECTURE: scenario.architecture,
      ENSURE_UBUNTU_APT_SOURCES_DIR: sourcesDirectory,
      ENSURE_UBUNTU_APT_OS_RELEASE: osReleaseFile,
    },
  };
};

describe('ensureUbuntuAptArchiveSource.sh', () => {
  it.each(scenarios)('$description', (scenario) => {
    const { environment, sourcesDirectory } = createFixture(scenario);

    const result = spawnSync('bash', [scriptPath], {
      env: environment,
      encoding: 'utf8',
    });

    expect(result.status).toBe(scenario.expectedExitStatus);
    const combinedOutput = `${result.stdout}${result.stderr}`;
    expect(combinedOutput.includes('::warning::')).toBe(
      scenario.expectedWarning,
    );
    expect(combinedOutput.includes('::error::')).toBe(
      scenario.expectedExitStatus !== 0,
    );

    const writtenFiles = fs.readdirSync(sourcesDirectory);
    if (scenario.expectedSourceFileContent === null) {
      expect(writtenFiles).toEqual([]);
      return;
    }
    expect(writtenFiles).toEqual([archiveSourceFileName]);
    expect(
      fs.readFileSync(
        path.join(sourcesDirectory, archiveSourceFileName),
        'utf8',
      ),
    ).toBe(scenario.expectedSourceFileContent);
  });
});
