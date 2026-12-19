import fs from 'fs';
import os from 'os';
import path from 'path';
import { NodeFileInboundServeStateRepository } from './NodeFileInboundServeStateRepository';

describe('NodeFileInboundServeStateRepository', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbound-state-'));
  afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

  it('creates the initial state file and merges updates against the fresh state', () => {
    const file = path.join(directory, 'nested', 'state.json');
    const repository = new NodeFileInboundServeStateRepository(file);
    expect(typeof repository.load().serviceStartedAtIso).toBe('string');
    repository.update(() => ({ gmailHistoryId: 'h2' }));
    repository.update(() => ({ chatSubscriptionName: 'subscriptions/chat' }));
    const loaded = repository.load();
    expect(loaded.gmailHistoryId).toBe('h2');
    expect(loaded.chatSubscriptionName).toBe('subscriptions/chat');
  });

  it('keeps the persisted list floor and service start across a restart', () => {
    const file = path.join(directory, 'floor.json');
    const first = new NodeFileInboundServeStateRepository(file);
    const startedAtIso = first.load().serviceStartedAtIso;
    first.update(() => ({ gmailListFloorIso: '2026-12-12T00:00:00Z' }));
    const restarted = new NodeFileInboundServeStateRepository(file).load();
    expect(restarted.gmailListFloorIso).toBe('2026-12-12T00:00:00Z');
    expect(restarted.serviceStartedAtIso).toBe(startedAtIso);
  });

  it('fills fields missing from a state file written by an earlier version', () => {
    const file = path.join(directory, 'legacy.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        serviceStartedAtIso: '2026-12-13T00:00:00Z',
        gmailHistoryId: 'h1',
      }),
    );
    const loaded = new NodeFileInboundServeStateRepository(file).load();
    expect(loaded.gmailHistoryId).toBe('h1');
    expect(loaded.gmailMessagesListedAtIso).toBeNull();
    expect(loaded.chatBaselineAtIso).toBeNull();
    expect(loaded.recentNewTaskCreatedAtIso).toEqual([]);
    expect(loaded.consumedCodeHolds).toEqual([]);
  });

  it('persists consumed-code holds and reloads them after a restart', () => {
    const file = path.join(directory, 'consumed-code-holds.json');
    const first = new NodeFileInboundServeStateRepository(file);
    first.update(() => ({
      consumedCodeHolds: [
        { messageId: 'm1', dueAtIso: '2026-12-13T00:05:00.000Z' },
      ],
    }));
    const restarted = new NodeFileInboundServeStateRepository(file).load();
    expect(restarted.consumedCodeHolds).toEqual([
      { messageId: 'm1', dueAtIso: '2026-12-13T00:05:00.000Z' },
    ]);
  });

  it('does not lose either reservation when concurrent updates read the same state', () => {
    const file = path.join(directory, 'concurrent.json');
    const initial = new NodeFileInboundServeStateRepository(file).load();
    const originalReadFileSync = fs.readFileSync;
    const readFileSync = jest.spyOn(fs, 'readFileSync');
    readFileSync
      .mockReturnValueOnce(JSON.stringify(initial))
      .mockReturnValueOnce(JSON.stringify(initial))
      .mockImplementation((...args) => originalReadFileSync(...args));

    const first = new NodeFileInboundServeStateRepository(file).update(
      (state) => ({
        recentNewTaskCreatedAtIso: [
          ...state.recentNewTaskCreatedAtIso,
          '2026-12-19T00:00:00Z',
        ],
      }),
    );
    const second = new NodeFileInboundServeStateRepository(file).update(
      (state) => ({
        recentNewTaskCreatedAtIso: [
          ...state.recentNewTaskCreatedAtIso,
          '2026-12-19T00:01:00Z',
        ],
      }),
    );

    expect(first.recentNewTaskCreatedAtIso).toContain('2026-12-19T00:00:00Z');
    expect(second.recentNewTaskCreatedAtIso).toContain('2026-12-19T00:01:00Z');
    expect(
      new NodeFileInboundServeStateRepository(file).load()
        .recentNewTaskCreatedAtIso,
    ).toEqual(
      expect.arrayContaining(['2026-12-19T00:00:00Z', '2026-12-19T00:01:00Z']),
    );
  });
});
