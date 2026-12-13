import fs from 'fs';
import os from 'os';
import path from 'path';
import { NodeFileInboundProcessedStateRepository } from './NodeFileInboundProcessedStateRepository';

describe('NodeFileInboundProcessedStateRepository', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbound-state-'));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('reports nothing processed when the state file does not exist yet', async () => {
    const repository = new NodeFileInboundProcessedStateRepository(
      path.join(directory, 'state.json'),
    );
    expect(await repository.isProcessed('gmail:m1')).toBe(false);
  });

  it('persists processed keys so a new instance does not reprocess them', async () => {
    const stateFilePath = path.join(directory, 'nested', 'state.json');
    await new NodeFileInboundProcessedStateRepository(
      stateFilePath,
    ).markProcessed(['gmail:m1']);
    const reopened = new NodeFileInboundProcessedStateRepository(stateFilePath);
    expect(await reopened.isProcessed('gmail:m1')).toBe(true);
    expect(await reopened.isProcessed('gmail:m2')).toBe(false);
  });

  it('refuses a state file with an unexpected shape instead of starting empty', async () => {
    const stateFilePath = path.join(directory, 'state.json');
    fs.writeFileSync(stateFilePath, '{"other": 1}');
    await expect(
      new NodeFileInboundProcessedStateRepository(stateFilePath).isProcessed(
        'gmail:m1',
      ),
    ).rejects.toThrow('unexpected shape');
  });
});
