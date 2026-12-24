import { spawnSync } from 'child_process';
import * as path from 'path';

const repositoryRoot = path.resolve(__dirname, '..');
const prettierPath = path.join(
  repositoryRoot,
  'node_modules',
  '.bin',
  'prettier',
);

test('root Prettier leaves the V2 UI package unchanged', () => {
  const result = spawnSync(
    prettierPath,
    ['--check', 'src/adapter/entry-points/console/v2/ui'],
    {
      cwd: repositoryRoot,
      encoding: 'utf8',
    },
  );
  const combinedOutput = `${result.stdout}${result.stderr}`;

  expect(result.status === 0 ? 0 : combinedOutput).toBe(0);
});
