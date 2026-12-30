import { spawn, type ChildProcess } from 'node:child_process';

export const startConsoleRecoveryServerProcess = (
  port: number,
  dataDirectory: string,
  stubPort: number,
): ChildProcess => {
  const script = `
    const esbuild = require('esbuild');
    require.extensions['.ts'] = (module, filename) => module._compile(esbuild.transformSync(require('fs').readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs', target: 'node20' }).code, filename);
    const { startWebServer } = require('./src/adapter/entry-points/console/webServer');
    const repository = new Proxy({}, { get: (_, method) => method === 'then' || typeof method === 'symbol' ? undefined : (...args) => fetch('http://127.0.0.1:' + process.argv[3], { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, args }) }).then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error); return data; }) });
    const project = { id: 'PVT_1', url: 'https://github.com/acme/projects/1', status: { name: 'Status', fieldId: 'status-field', statuses: [{ id: 'status-todo', name: 'Todo', color: 'BLUE', description: '' }] }, story: { name: 'Story', fieldId: 'story-field', databaseId: 1, stories: [], workflowManagementStory: { id: 'workflow', name: 'Workflow' } } };
    startWebServer({ accessToken: 'console-recovery-test-token', consoleDataOutputDir: process.argv[1], consoleActionStoreDir: process.argv[1], uiDistDir: process.argv[1], inTmuxDataDir: null, dashboardDir: null, dashboardDataDir: null, dashboardProjectNames: [], issueRepository: repository, resolveProjectRepository: () => repository, resolveProject: async pjcode => pjcode === 'acme' ? { pjcode, project } : null, isPjcodeConfigured: pjcode => pjcode === 'acme', isRepositoryConfigured: (owner, repo) => owner === 'acme' && repo === 'repo', port: Number(process.argv[2]) }).then(() => console.log('RECOVERY_READY')).catch(error => { console.error(error); process.exitCode = 1; });
  `;
  return spawn(
    process.execPath,
    ['-e', script, dataDirectory, String(port), String(stubPort)],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
};
