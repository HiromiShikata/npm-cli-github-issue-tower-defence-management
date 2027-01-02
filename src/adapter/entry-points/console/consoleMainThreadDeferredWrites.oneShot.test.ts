import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repositoryPath = path.join(
  __dirname,
  '..',
  'handlers',
  'FileSystemConsoleTabsRepository.ts',
);

const readListItems = (filePath: string): unknown => {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return typeof parsed === 'object' && parsed !== null && 'items' in parsed
    ? parsed.items
    : undefined;
};

describe('one-shot console deferred writes', () => {
  test('keeps a one-shot process alive and flushes its deferred write before exit', async () => {
    const outputDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-one-shot-'),
    );
    const projectDirectory = path.join(outputDirectory, 'example');
    const lockPath = path.join(projectDirectory, '.console-list-write.lock');
    const sourcePath = path.join(projectDirectory, 'todo', 'list.json');
    const targetPath = path.join(projectDirectory, 'queued', 'list.json');
    fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(lockPath, 'holder');
    fs.writeFileSync(
      sourcePath,
      JSON.stringify({
        items: [
          {
            projectItemId: 'one-shot-item',
            url: 'https://github.com/example/project/issues/1',
          },
        ],
      }),
    );
    fs.writeFileSync(targetPath, JSON.stringify({ items: [] }));

    const childScript = `
      const fs = require('node:fs');
      const typescript = require('typescript');
      require.extensions['.ts'] = (module, fileName) => {
        const source = fs.readFileSync(fileName, 'utf8');
        const output = typescript.transpileModule(source, {
          compilerOptions: {
            module: typescript.ModuleKind.CommonJS,
            target: typescript.ScriptTarget.ES2022,
            esModuleInterop: true,
          },
        }).outputText;
        module._compile(output, fileName);
      };
      const { FileSystemConsoleTabsRepository } = require(${JSON.stringify(repositoryPath)});
      const repository = new FileSystemConsoleTabsRepository(${JSON.stringify(outputDirectory)}, 'example');
      repository.patchIssueTabTransition({
        projectItemId: 'one-shot-item',
        item: {
          projectItemId: 'one-shot-item',
          itemId: 'one-shot-item',
          url: 'https://github.com/example/project/issues/1',
          title: 'One shot',
          repo: 'project',
          nameWithOwner: 'example/project',
          number: 1,
          isPr: false,
          story: '',
          status: 'Queued',
          agent: null,
          nextActionDate: null,
          nextActionHour: null,
          dependedIssueUrls: [],
          labels: [],
          createdAt: '2027-01-01T00:00:00.000Z',
          updatedAt: null,
          bodyDigest: '',
          relatedOpenPullRequestUrls: [],
        },
        targetTabName: 'queued',
      });
      process.stdout.write('queued\\n');
    `;

    const child = spawn(process.execPath, ['-e', childScript], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let exited = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
    });
    const exit = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        exited = true;
        resolve({ code, signal });
      });
    });

    try {
      await new Promise<void>((resolve) => {
        const check = (): void => {
          if (output.includes('queued')) {
            resolve();
            return;
          }
          setImmediate(check);
        };
        check();
      });
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(exited).toBe(false);
      fs.unlinkSync(lockPath);
      const result = await exit;
      expect(result).toEqual({ code: 0, signal: null });
      expect(readListItems(targetPath)).toEqual([
        expect.objectContaining({ projectItemId: 'one-shot-item' }),
      ]);
    } finally {
      if (!exited) child.kill();
      fs.rmSync(outputDirectory, { recursive: true, force: true });
    }
  }, 30000);
});
