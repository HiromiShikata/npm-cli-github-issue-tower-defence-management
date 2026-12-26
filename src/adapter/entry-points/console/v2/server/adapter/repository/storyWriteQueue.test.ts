import { runStoryWriteExclusively } from './storyWriteQueue';

const flush = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

describe('storyWriteQueue', () => {
  it('runs writes one at a time in call order', async () => {
    const writes: string[] = [];
    let resolveFirst: () => void = () => undefined;
    let resolveSecond: () => void = () => undefined;
    const first = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    const second = new Promise<void>((resolve) => {
      resolveSecond = resolve;
    });

    const firstWrite = runStoryWriteExclusively(async () => {
      writes.push('first');
      await first;
    });
    const secondWrite = runStoryWriteExclusively(async () => {
      writes.push('second');
      await second;
    });

    await flush();
    expect(writes).toEqual(['first']);

    resolveFirst();
    await flush();
    expect(writes).toEqual(['first', 'second']);

    resolveSecond();
    await Promise.all([firstWrite, secondWrite]);
  });

  it('runs the next write after a rejected write', async () => {
    const writes: string[] = [];
    const firstWrite = runStoryWriteExclusively(async () => {
      writes.push('first');
      throw new Error('write failed');
    });
    const secondWrite = runStoryWriteExclusively(async () => {
      writes.push('second');
    });

    await expect(firstWrite).rejects.toThrow('write failed');
    await secondWrite;

    expect(writes).toEqual(['first', 'second']);
  });
});
