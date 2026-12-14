import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';

describe('inbound state JSON file', () => {
  it('returns null only for missing files and atomically creates parent directories', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbound-json-'));
    try {
      const filePath = path.join(directory, 'nested', 'state.json');
      expect(await readJsonFileOrNull(filePath)).toBeNull();
      await writeJsonFileAtomically(filePath, { value: 1 });
      expect(await readJsonFileOrNull(filePath)).toEqual({ value: 1 });
      fs.writeFileSync(filePath, '{');
      await expect(readJsonFileOrNull(filePath)).rejects.toThrow();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
