import fs from 'fs';
import os from 'os';
import path from 'path';
import { NodeFileInboundProcessedStateRepository } from './NodeFileInboundProcessedStateRepository';

describe('NodeFileInboundProcessedStateRepository concurrent writes', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-state-concurrent-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('persists every key from concurrent calls on one instance', async () => {
    const stateFilePath = path.join(directory, 'state.json');
    const repository = new NodeFileInboundProcessedStateRepository(
      stateFilePath,
    );
    const messageKeys = Array.from(
      { length: 20 },
      (_, index) => `gmail:message-${index}`,
    );

    await Promise.all(
      messageKeys.map((messageKey) => repository.markProcessed([messageKey])),
    );

    const state: unknown = JSON.parse(
      await fs.promises.readFile(stateFilePath, 'utf8'),
    );
    expect(state).toHaveProperty('processedMessageKeys.length', 20);
    for (const messageKey of messageKeys)
      expect(state).toHaveProperty(
        'processedMessageKeys',
        expect.arrayContaining([messageKey]),
      );
  });

  it('merges keys when two instances write after both have loaded the file', async () => {
    const stateFilePath = path.join(directory, 'state.json');
    const firstRepository = new NodeFileInboundProcessedStateRepository(
      stateFilePath,
    );
    const secondRepository = new NodeFileInboundProcessedStateRepository(
      stateFilePath,
    );

    expect(await firstRepository.isProcessed('gmail:before-first-write')).toBe(
      false,
    );
    expect(
      await secondRepository.isProcessed('gmail:before-second-write'),
    ).toBe(false);

    await firstRepository.markProcessed(['gmail:first-instance']);
    await secondRepository.markProcessed(['gmail:second-instance']);

    const state: unknown = JSON.parse(
      await fs.promises.readFile(stateFilePath, 'utf8'),
    );
    expect(state).toEqual({
      processedMessageKeys: ['gmail:first-instance', 'gmail:second-instance'],
    });
    expect(await firstRepository.isProcessed('gmail:second-instance')).toBe(
      true,
    );
    expect(await secondRepository.isProcessed('gmail:first-instance')).toBe(
      true,
    );
  });

  it('persists every key from concurrent calls on two instances', async () => {
    const stateFilePath = path.join(directory, 'state.json');
    const firstRepository = new NodeFileInboundProcessedStateRepository(
      stateFilePath,
    );
    const secondRepository = new NodeFileInboundProcessedStateRepository(
      stateFilePath,
    );
    const firstMessageKeys = Array.from(
      { length: 20 },
      (_, index) => `gmail:first-instance-${index}`,
    );
    const secondMessageKeys = Array.from(
      { length: 20 },
      (_, index) => `chat:second-instance-${index}`,
    );

    await Promise.all([
      ...firstMessageKeys.map((messageKey) =>
        firstRepository.markProcessed([messageKey]),
      ),
      ...secondMessageKeys.map((messageKey) =>
        secondRepository.markProcessed([messageKey]),
      ),
    ]);

    const state: unknown = JSON.parse(
      await fs.promises.readFile(stateFilePath, 'utf8'),
    );
    const expectedKeys = [...firstMessageKeys, ...secondMessageKeys];
    expect(state).toHaveProperty(
      'processedMessageKeys.length',
      expectedKeys.length,
    );
    expect(state).toHaveProperty(
      'processedMessageKeys',
      expect.arrayContaining(expectedKeys),
    );
  });
});
