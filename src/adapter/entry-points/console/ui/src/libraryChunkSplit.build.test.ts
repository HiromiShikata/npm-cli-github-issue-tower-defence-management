import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const configFile = path.resolve(__dirname, '../vite.config.ts');
const mainModule = path.resolve(__dirname, 'main.tsx');
const execFileAsync = promisify(execFile);

type BuildFiles = {
  indexHtml?: string;
  assets: Map<string, string>;
};

async function buildConsoleUi(
  options: { changeMainModule?: string; mode?: string } = {},
): Promise<BuildFiles> {
  const outDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'console-ui-library-chunk-'),
  );
  const script = path.join(outDir, 'build.mjs');
  const viteModule = require.resolve('vite');
  try {
    await fs.writeFile(
      script,
      `import { build } from ${JSON.stringify(viteModule)};
await build({
  configFile: ${JSON.stringify(configFile)},
  mode: ${JSON.stringify(options.mode)},
  plugins: ${
    options.changeMainModule === undefined
      ? '[]'
      : `[{
    name: 'test-change-console-entry',
    transform(code, id) {
      if (id.split('?')[0] !== ${JSON.stringify(mainModule)}) return;
      return code + '\\nglobalThis.__consoleLibraryChunkProbe = ' + ${JSON.stringify(JSON.stringify(options.changeMainModule))} + ';';
    },
  }]`
  },
  build: { outDir: ${JSON.stringify(outDir)}, emptyOutDir: true },
});
`,
    );
    await execFileAsync(process.execPath, [script], { timeout: 600000 });

    const assetsDir = path.join(outDir, 'assets');
    const assetNames = await fs.readdir(assetsDir);
    const assets = new Map<string, string>();
    for (const assetName of assetNames) {
      assets.set(
        assetName,
        await fs.readFile(path.join(assetsDir, assetName), 'utf8'),
      );
    }
    const indexPath = path.join(outDir, 'index.html');
    let indexHtml: string | undefined;
    try {
      indexHtml = await fs.readFile(indexPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    return { indexHtml, assets };
  } finally {
    await fs.rm(outDir, { recursive: true, force: true });
  }
}

function referencedAssetNames(indexHtml: string, attribute: 'src' | 'href') {
  return Array.from(
    indexHtml.matchAll(new RegExp(`${attribute}="/assets/([^\"]+)"`, 'g')),
    (match) => match[1],
  );
}

function libraryChunkName(indexHtml: string): string {
  const preloaded = referencedAssetNames(indexHtml, 'href').find((name) =>
    name.endsWith('.js'),
  );
  if (preloaded === undefined) {
    throw new Error('index.html has no preloaded JavaScript library chunk');
  }
  return preloaded;
}

it('references a separate library chunk from the production app shell', async () => {
  const output = await buildConsoleUi();
  expect(output.indexHtml).toBeDefined();
  const indexHtml = output.indexHtml as string;
  const entryNames = referencedAssetNames(indexHtml, 'src');
  const libraryName = libraryChunkName(indexHtml);

  expect(entryNames).toHaveLength(1);
  expect(libraryName).not.toBe(entryNames[0]);
  expect(output.assets.has(libraryName)).toBe(true);
  expect(output.assets.get(libraryName)).toMatch(
    /react|scheduler|marked|dompurify/i,
  );
});

it('keeps the library chunk stable when only the app entry changes', async () => {
  const outputs = await Promise.all([
    buildConsoleUi(),
    buildConsoleUi({ changeMainModule: `test-entry-change-${Math.random()}` }),
  ]);
  const names = outputs.map(({ indexHtml }) => ({
    entry: referencedAssetNames(indexHtml as string, 'src')[0],
    library: libraryChunkName(indexHtml as string),
  }));

  expect(names[0].library).toBe(names[1].library);
  expect(names[0].entry).not.toBe(names[1].entry);
});

it('keeps the mermaid-frame build as one IIFE asset', async () => {
  const output = await buildConsoleUi({ mode: 'mermaid-frame' });
  const javascriptAssets = Array.from(output.assets.keys()).filter((name) =>
    name.endsWith('.js'),
  );
  const mermaidFrame = output.assets.get('mermaid-frame.js');

  expect(javascriptAssets).toEqual(['mermaid-frame.js']);
  expect(mermaidFrame).toBeDefined();
  expect(mermaidFrame).not.toMatch(/^(?:\s*)(?:import|export)\b/m);
});
