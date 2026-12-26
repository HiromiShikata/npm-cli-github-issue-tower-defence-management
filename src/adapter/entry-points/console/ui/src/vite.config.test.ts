import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

it('combines the public service worker with the push listener bundle', async () => {
  const outputDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'console-service-worker-'),
  );
  const sourceConfigPath = path.join(__dirname, '../vite.config.ts');
  const sourceConfig = await fs.readFile(sourceConfigPath, 'utf8');
  const temporaryConfigPath = path.join(
    path.dirname(sourceConfigPath),
    `.vite.config.test-${process.pid}.ts`,
  );
  const temporaryConfig = sourceConfig
    .replaceAll(
      "path.resolve(__dirname, '../ui-dist')",
      JSON.stringify(outputDirectory),
    )
    .replaceAll(
      "path.resolve(__dirname, '../ui-dist',",
      `path.resolve(${JSON.stringify(outputDirectory)},`,
    )
    .replaceAll(
      "path.resolve(__dirname, '../ui-dist/",
      `path.resolve(${JSON.stringify(outputDirectory)}, '`,
    );
  try {
    await fs.writeFile(temporaryConfigPath, temporaryConfig);
    await execFileAsync(
      process.execPath,
      [
        path.resolve(
          path.dirname(require.resolve('vite')),
          '../../bin/vite.js',
        ),
        'build',
        '--config',
        temporaryConfigPath,
        '--mode',
        'service-worker-push',
        '--outDir',
        outputDirectory,
      ],
      { timeout: 600000 },
    );
    const pluginScript = path.join(outputDirectory, 'invoke-plugin.mjs');
    await fs.writeFile(
      pluginScript,
      `import { loadConfigFromFile } from ${JSON.stringify(require.resolve('vite'))};
const loadedConfig = await loadConfigFromFile(
  { command: 'build', mode: 'service-worker-push' },
  ${JSON.stringify(temporaryConfigPath)},
);
const serviceWorkerPlugin = loadedConfig.config.plugins.find(
  (plugin) => plugin.name === 'write-combined-console-service-worker',
);
if (serviceWorkerPlugin?.writeBundle === undefined) {
  throw new Error('Service worker output plugin missing');
}
await serviceWorkerPlugin.writeBundle(
  {},
  { 'console-push-worker.js': { fileName: 'console-push-worker.js' } },
);
`,
    );
    await execFileAsync(process.execPath, [pluginScript], { timeout: 600000 });

    const [publicWorker, combinedWorker] = await Promise.all([
      fs.readFile(path.join(__dirname, '../public/sw.js'), 'utf8'),
      fs.readFile(path.join(outputDirectory, 'sw.js'), 'utf8'),
    ]);

    expect(combinedWorker.startsWith(`${publicWorker}\n`)).toBe(true);
    expect(combinedWorker).toMatch(/addEventListener\(['"`]push['"`]/);
    expect(combinedWorker).toMatch(/waitUntil/);
  } finally {
    await fs.unlink(temporaryConfigPath).catch(() => undefined);
    await fs.rm(outputDirectory, { recursive: true, force: true });
  }
});
