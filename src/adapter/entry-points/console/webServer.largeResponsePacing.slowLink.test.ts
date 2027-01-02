import * as http2 from 'node:http2';
import {
  BYTES_BEFORE_OPERATIONS,
  createPacingFixture,
  loadImagesWithOperations,
  loadWebServer,
  OPERATION_COUNT,
  OPERATION_INTERVAL_MS,
  OPERATION_LIMIT_MS,
  openSession,
  removePacingFixture,
  SLOW_LINK,
  startShapedRelay,
  type WebServerModule,
} from './largeResponseLinkSimulation';

const IMAGES_DEADLINE_MS = 100_000;

// Reads the images and the operations over a 1.5 Mbps, 260 ms round trip link,
// with the server either unpaced (before pacing) or paced (after pacing).
const measureSlowLink = async (
  pacing: 'paced' | 'unpaced',
): Promise<{ latencies: number[]; imagesReadMs: number }> => {
  const webServer: WebServerModule = await loadWebServer(pacing);
  const fixture = await createPacingFixture();
  const server = await webServer.startWebServer(fixture.serverOptions);
  const relay = await startShapedRelay(fixture.httpsPort, SLOW_LINK);
  let session: http2.ClientHttp2Session | undefined;
  try {
    session = await openSession(relay.port, fixture.certificate);
    const result = await loadImagesWithOperations(session, {
      operationCount: OPERATION_COUNT,
      operationIntervalMs: OPERATION_INTERVAL_MS,
      bytesBeforeOperations: BYTES_BEFORE_OPERATIONS,
      imagesDeadlineMs: IMAGES_DEADLINE_MS,
    });
    console.log(
      `${pacing}: operation latencies ms: ${result.latencies.join(' ')}; images read ms: ${result.imagesReadMs}`,
    );
    return result;
  } finally {
    session?.destroy();
    await relay.close();
    await webServer.stopWebServer(server);
    removePacingFixture(fixture);
  }
};

describe('console large image pacing over a slow link', () => {
  it('answers each operation within 1000 ms while 20 images arrive, and reads the images no more than 10% slower than before pacing', async () => {
    const before = await measureSlowLink('unpaced');
    const after = await measureSlowLink('paced');

    expect(Math.max(...before.latencies)).toBeGreaterThan(OPERATION_LIMIT_MS);
    expect(after.latencies.length).toBe(OPERATION_COUNT);
    expect(Math.max(...after.latencies)).toBeLessThan(OPERATION_LIMIT_MS);
    expect(after.imagesReadMs).toBeLessThanOrEqual(before.imagesReadMs * 1.1);
  }, 400_000);
});
