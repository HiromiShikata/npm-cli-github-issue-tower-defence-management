import { ReadOnlyInboundProcessedStateRepository } from './ReadOnlyInboundProcessedStateRepository';
describe('ReadOnlyInboundProcessedStateRepository', () => {
  it('delegates reads and never marks', async () => {
    const real = {
      isProcessed: jest.fn(async () => true),
      markProcessed: jest.fn(),
    };
    const r = new ReadOnlyInboundProcessedStateRepository(real);
    expect(await r.isProcessed('slack:m1')).toBe(true);
    await r.markProcessed(['slack:m1']);
    expect(real.isProcessed).toHaveBeenCalledWith('slack:m1');
    expect(real.markProcessed).not.toHaveBeenCalled();
  });
});
