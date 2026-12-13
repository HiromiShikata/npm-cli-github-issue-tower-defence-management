import { NodeFileInboundServeStateRepository } from './NodeFileInboundServeStateRepository';

describe('NodeFileInboundServeStateRepository', () => {
  it('loads the initial state and saves a JSON state through the repository contract', () => {
    const repository = new NodeFileInboundServeStateRepository('/tmp/inbound-state.json');
    expect(repository.load()).toEqual(expect.objectContaining({ serviceStartedAtIso: expect.any(String) }));
    const before = repository.load();
    repository.save({ ...before, gmailHistoryId: 'h2' });
    expect(repository.load().gmailHistoryId).toBe('h2');
  });
});
