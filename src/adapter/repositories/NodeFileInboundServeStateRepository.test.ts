import { NodeFileInboundServeStateRepository } from './NodeFileInboundServeStateRepository';

describe('NodeFileInboundServeStateRepository', () => {
  it('loads the initial state and saves a JSON state through the repository contract', () => {
    const repository = new NodeFileInboundServeStateRepository(
      '/tmp/inbound-state.json',
    );
    expect(typeof repository.load().serviceStartedAtIso).toBe('string');
    const before = repository.load();
    repository.save({ ...before, gmailHistoryId: 'h2' });
    expect(repository.load().gmailHistoryId).toBe('h2');
  });
});
