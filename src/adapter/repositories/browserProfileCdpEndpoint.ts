import { execFile } from 'child_process';
import { readFile } from 'fs/promises';

export type BrowserProfileReader = {
  browserProfileName: string;
  browserPortCommand: string[];
};

export type BrowserProfileCdpEndpointDependencies = {
  runCommand: (argv: string[]) => Promise<string>;
  readPortFile: (portFilePath: string) => Promise<string>;
};

const runCommand = (argv: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    const [command, ...args] = argv;
    execFile(
      command,
      args,
      { encoding: 'utf8', timeout: 120000 },
      (error, stdout) => {
        if (error)
          reject(new Error(`browser port command failed: ${error.message}`));
        else resolve(stdout);
      },
    );
  });

const defaultDependencies: BrowserProfileCdpEndpointDependencies = {
  runCommand,
  readPortFile: (portFilePath) => readFile(portFilePath, 'utf8'),
};

export const cdpEndpointUrlOfBrowserProfile = async (
  reader: BrowserProfileReader,
  dependencies: BrowserProfileCdpEndpointDependencies = defaultDependencies,
): Promise<string> => {
  const output = await dependencies.runCommand([
    ...reader.browserPortCommand,
    reader.browserProfileName,
  ]);
  const running = output.match(/--remote-debugging-port=([0-9]+)/);
  if (running) return `http://127.0.0.1:${running[1]}`;
  const portFile = output.match(/Port file:\s*(\S+)/);
  if (!portFile)
    throw new Error(
      `browser port command printed neither a debugging port nor a Port file line for profile ${reader.browserProfileName}`,
    );
  const port = (await dependencies.readPortFile(portFile[1])).trim();
  if (!/^[0-9]+$/.test(port))
    throw new Error(
      `browser port file for profile ${reader.browserProfileName} does not hold a port number`,
    );
  return `http://127.0.0.1:${port}`;
};
