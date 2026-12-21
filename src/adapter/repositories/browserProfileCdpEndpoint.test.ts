import { cdpEndpointUrlOfBrowserProfile } from './browserProfileCdpEndpoint';

const reader = {
  browserProfileName: 'example-profile',
  browserPortCommand: ['port-tool', '--profile-name'],
};

describe('cdpEndpointUrlOfBrowserProfile', () => {
  it('uses the debugging port of a running browser on each call', async () => {
    const runCommand = jest.fn(
      async () => '--remote-debugging-port=9347 --user-data-dir=/p\n',
    );

    await expect(
      cdpEndpointUrlOfBrowserProfile(reader, {
        runCommand,
        readPortFile: jest.fn(),
      }),
    ).resolves.toBe('http://127.0.0.1:9347');
    expect(runCommand).toHaveBeenCalledWith([
      'port-tool',
      '--profile-name',
      'example-profile',
    ]);
  });

  it('reads the port from the port file when the browser is not running', async () => {
    const readPortFile = jest.fn(async () => '9511\n');

    await expect(
      cdpEndpointUrlOfBrowserProfile(reader, {
        runCommand: async () =>
          'Port file: /tmp/example-profile/DevToolsActivePort\n',
        readPortFile,
      }),
    ).resolves.toBe('http://127.0.0.1:9511');
    expect(readPortFile).toHaveBeenCalledWith(
      '/tmp/example-profile/DevToolsActivePort',
    );
  });

  it('rejects output that gives neither a port nor a port file', async () => {
    await expect(
      cdpEndpointUrlOfBrowserProfile(reader, {
        runCommand: async () => 'nothing useful',
        readPortFile: jest.fn(),
      }),
    ).rejects.toThrow('neither a debugging port nor a Port file line');
  });

  it('rejects a port file that does not hold a port number', async () => {
    await expect(
      cdpEndpointUrlOfBrowserProfile(reader, {
        runCommand: async () => 'Port file: /tmp/x\n',
        readPortFile: async () => 'not-a-port',
      }),
    ).rejects.toThrow('does not hold a port number');
  });

  it('rejects when the browser port command cannot run', async () => {
    await expect(
      cdpEndpointUrlOfBrowserProfile({
        browserProfileName: 'example-profile',
        browserPortCommand: ['/nonexistent/browser-port-command-for-test'],
      }),
    ).rejects.toThrow('browser port command failed');
  });

  it('propagates a failure to read the port file', async () => {
    await expect(
      cdpEndpointUrlOfBrowserProfile(reader, {
        runCommand: async () => 'Port file: /tmp/missing\n',
        readPortFile: async () => {
          throw new Error('ENOENT: no such file');
        },
      }),
    ).rejects.toThrow('ENOENT: no such file');
  });
});
