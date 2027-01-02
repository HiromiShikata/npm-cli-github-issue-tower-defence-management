import type { startWebServer } from './webServer';
import {
  createPacingFixture,
  FAST_LINK,
  loadImagesWithOperations,
  loadWebServer,
  median,
  openSession,
  removePacingFixture,
  startShapedRelay,
  type PacingFixture,
  type WebServerModule,
} from './largeResponseLinkSimulation';

const ROUNDS = 5;
const IMAGES_DEADLINE_MS = 30_000;

type Target = {
  webServer: WebServerModule;
  fixture: PacingFixture;
  server: Awaited<ReturnType<typeof startWebServer>>;
};

const startTarget = async (pacing: 'paced' | 'unpaced'): Promise<Target> => {
  const webServer = await loadWebServer(pacing);
  const fixture = await createPacingFixture();
  const server = await webServer.startWebServer(fixture.serverOptions);
  return { webServer, fixture, server };
};

const readImagesOnce = async (target: Target): Promise<number> => {
  const relay = await startShapedRelay(target.fixture.httpsPort, FAST_LINK);
  const session = await openSession(relay.port, target.fixture.certificate);
  try {
    const result = await loadImagesWithOperations(session, {
      operationCount: 0,
      operationIntervalMs: 0,
      bytesBeforeOperations: 0,
      imagesDeadlineMs: IMAGES_DEADLINE_MS,
    });
    return result.imagesReadMs;
  } finally {
    session.destroy();
    await relay.close();
  }
};

describe('console large image pacing over a fast link', () => {
  it('reads 20 images no more than 10% slower than before pacing, comparing the median of 5 runs each', async () => {
    const unpaced = await startTarget('unpaced');
    const paced = await startTarget('paced');
    const unpacedMs: number[] = [];
    const pacedMs: number[] = [];
    try {
      for (let round = 0; round < ROUNDS; round += 1) {
        unpacedMs.push(await readImagesOnce(unpaced));
        pacedMs.push(await readImagesOnce(paced));
      }
      console.log(
        `fast link images read ms, before: ${unpacedMs.join(' ')} (median ${median(unpacedMs)}); after: ${pacedMs.join(' ')} (median ${median(pacedMs)})`,
      );
      expect(median(pacedMs)).toBeLessThanOrEqual(median(unpacedMs) * 1.1);
    } finally {
      await unpaced.webServer.stopWebServer(unpaced.server);
      await paced.webServer.stopWebServer(paced.server);
      removePacingFixture(unpaced.fixture);
      removePacingFixture(paced.fixture);
    }
  }, 300_000);
});
