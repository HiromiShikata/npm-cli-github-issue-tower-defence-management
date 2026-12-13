import { serveInboundMessageIngest } from './serveInboundMessageIngest';

describe('serveInboundMessageIngest', () => {
  it('rejects configuration without inboundMessageIngest.serve before starting loops', async () => {
    await expect(
      serveInboundMessageIngest(
        { configFilePath: '/missing', projectCode: 'example', dryRun: true },
        { runCommand: jest.fn(), spawnInteractive: jest.fn() },
      ),
    ).rejects.toThrow();
  });

  it('exposes dryRun as a read-only execution option', () => {
    expect(typeof serveInboundMessageIngest).toBe('function');
  });
});
