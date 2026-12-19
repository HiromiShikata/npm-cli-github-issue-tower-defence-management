import fs from 'fs';
import os from 'os';
import path from 'path';
import type { InboundThreadAnswer } from '../../domain/entities/inboundMessage/InboundThreadAnswer';
import { NodeFileInboundThreadAnswerRepository } from './NodeFileInboundThreadAnswerRepository';

let directory: string;
let filePath: string;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'thread-answers-'));
  filePath = path.join(directory, 'thread-answers.json');
});

afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

const answer = (
  threadKey: string,
  answeredAtIso: string,
): InboundThreadAnswer => ({
  threadKey,
  answeredAtIso,
});

describe('NodeFileInboundThreadAnswerRepository', () => {
  it('reads no answers when the state file does not exist yet', async () => {
    const repository = new NodeFileInboundThreadAnswerRepository(filePath);
    await expect(repository.readAnswers()).resolves.toEqual([]);
  });

  it.each([
    [
      'a single answer round-trips',
      [answer('T1', '2026-12-18T10:00:00Z')],
      [answer('T1', '2026-12-18T10:00:00Z')],
    ],
    [
      'a later answer of a thread replaces the earlier one',
      [
        answer('T1', '2026-12-18T10:00:00Z'),
        answer('T1', '2026-12-18T11:00:00Z'),
      ],
      [answer('T1', '2026-12-18T11:00:00Z')],
    ],
    [
      'an earlier answer arriving after a later one does not replace it',
      [
        answer('T1', '2026-12-18T11:00:00Z'),
        answer('T1', '2026-12-18T10:00:00Z'),
      ],
      [answer('T1', '2026-12-18T11:00:00Z')],
    ],
    [
      'answers of two threads are both kept',
      [
        answer('T1', '2026-12-18T10:00:00Z'),
        answer('T2', '2026-12-18T09:00:00Z'),
      ],
      [
        answer('T1', '2026-12-18T10:00:00Z'),
        answer('T2', '2026-12-18T09:00:00Z'),
      ],
    ],
  ])('%s', async (_label, recorded, expected) => {
    const repository = new NodeFileInboundThreadAnswerRepository(filePath);
    for (const item of recorded) await repository.recordAnswer(item);
    const read = await repository.readAnswers();
    expect(
      [...read].sort((a, b) => a.threadKey.localeCompare(b.threadKey)),
    ).toEqual(expected);
    expect(fs.existsSync(filePath)).toBe(true);
  });

  it('rejects a state file of an unexpected shape instead of reading no answers', async () => {
    fs.writeFileSync(filePath, JSON.stringify({ unexpected: true }));
    const repository = new NodeFileInboundThreadAnswerRepository(filePath);
    await expect(repository.readAnswers()).rejects.toThrow();
  });
});
