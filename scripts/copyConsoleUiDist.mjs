import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const sourceDir = path.join(
  repoRoot,
  'src',
  'adapter',
  'entry-points',
  'console',
  'ui-dist',
);
const targetDir = path.join(
  repoRoot,
  'bin',
  'adapter',
  'entry-points',
  'console',
  'ui-dist',
);

if (!existsSync(sourceDir)) {
  throw new Error(
    `Console UI build output not found at ${sourceDir}. Run "npm run build:console-ui" first.`,
  );
}

rmSync(targetDir, { recursive: true, force: true });
mkdirSync(path.dirname(targetDir), { recursive: true });
cpSync(sourceDir, targetDir, { recursive: true });

const v2SourceDir = path.join(
  repoRoot,
  'src',
  'adapter',
  'entry-points',
  'console',
  'v2',
  'ui',
  'dist',
);
const v2TargetDir = path.join(
  repoRoot,
  'bin',
  'adapter',
  'entry-points',
  'console',
  'v2-ui-dist',
);
if (!existsSync(v2SourceDir)) {
  throw new Error(
    `Console V2 UI build output not found at ${v2SourceDir}. Run "npm run build:console-v2-ui" first.`,
  );
}
rmSync(v2TargetDir, { recursive: true, force: true });
mkdirSync(path.dirname(v2TargetDir), { recursive: true });
cpSync(v2SourceDir, v2TargetDir, { recursive: true });

process.stdout.write(`Copied console UI dist to ${targetDir}\n`);
process.stdout.write(`Copied console V2 UI dist to ${v2TargetDir}\n`);
