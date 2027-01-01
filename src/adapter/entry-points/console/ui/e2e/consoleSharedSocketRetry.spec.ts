import { createHash, X509Certificate } from 'node:crypto';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import { chromium, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test.setTimeout(180_000);

for (const scenario of ['B1', 'B2'] as const) {
  test(`${scenario}: seven independent operations arrive within the deadline`, async () => {
    const harness = await startConsoleE2eHarness({
      https: true,
      extraWorkflowBlockerItemCount: 6,
    });
    const target = new URL(harness.appRootUrl);
    const targetPort = Number(target.port);
    const pairs: { client: Socket; upstream: Socket; blocked: boolean }[] = [];
    let blockNew = false;
    let delayNew = false;
    const relay = createServer((client) => {
      const upstream = connect(targetPort, '127.0.0.1');
      const pair = { client, upstream, blocked: blockNew };
      pairs.push(pair);
      client.on('error', () => undefined);
      upstream.on('error', () => undefined);
      let delaying = delayNew;
      let delayStarted = false;
      const buffered: Buffer[] = [];
      client.on('data', (bytes: Buffer) => {
        if (pair.blocked) return;
        if (delaying) {
          buffered.push(bytes);
          if (!delayStarted) {
            delayStarted = true;
            setTimeout(() => {
              delaying = false;
              if (!pair.blocked)
                for (const chunk of buffered) upstream.write(chunk);
            }, 2000);
          }
        } else upstream.write(bytes);
      });
      upstream.on('data', (bytes) => {
        pair.blocked || client.write(bytes);
      });
      client.on('end', () => {
        pair.blocked || upstream.end();
      });
      upstream.on('end', () => {
        pair.blocked || client.end();
      });
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    const certificate = new X509Certificate(harness.certificatePem ?? '');
    const key = certificate.publicKey.export({ type: 'spki', format: 'der' });
    const hash = createHash('sha256').update(key).digest('base64');
    const browser = await chromium.launch({
      args: [`--ignore-certificate-errors-spki-list=${hash}`],
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 1600, height: 1800 },
      });
      await page.addInitScript(() => {
        const actions: { id: string; itemUrl?: string; apiPath?: string }[] =
          [];
        Object.assign(window, { acceptanceActions: actions });
        const add = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function (
          value: unknown,
          key?: IDBValidKey,
        ) {
          if (
            this.name === 'submits' &&
            typeof value === 'object' &&
            value !== null &&
            'id' in value
          ) {
            actions.push(
              value as { id: string; itemUrl?: string; apiPath?: string },
            );
          }
          return key === undefined
            ? add.call(this, value)
            : add.call(this, value, key);
        };
      });
      target.port = String((relay.address() as AddressInfo).port);
      await page.goto(target.href, { waitUntil: 'domcontentloaded' });
      await page
        .locator('.console-tab', { hasText: 'Workflow Blocker' })
        .click();
      const titles = [
        'Resolve the shared GitHub token rate-limit exhaustion blocker',
        ...Array.from(
          { length: 6 },
          (_, index) => `Extra workflow blocker ${index + 1}`,
        ),
      ];
      // Populate the detail cache while the network is healthy.
      for (const title of titles) {
        await page.locator('.console-item-row', { hasText: title }).click();
        await expect(page.getByTitle('Change agent or story')).toBeVisible();
        await page
          .locator('.console-tab', { hasText: 'Workflow Blocker' })
          .click();
      }
      for (const pair of pairs) pair.blocked = true;
      blockNew = scenario === 'B2';
      delayNew = scenario === 'B1';
      const blackholeAt = Date.now();
      const presses: { id: string; pressedAt: number }[] = [];
      for (const [index, title] of titles.entries()) {
        const due = blackholeAt + index * (scenario === 'B1' ? 2000 : 1000);
        await page.waitForTimeout(Math.max(0, due - Date.now()));
        const row = page.locator('.console-item-row', { hasText: title });
        if (!(await row.isVisible()))
          await page
            .locator('.console-tab', { hasText: 'Workflow Blocker' })
            .click();
        await row.click();
        // Keep pending undo timers intact while allowing access to the toolbar.
        await page.locator('.console-undo-toast').evaluateAll((toasts) => {
          for (const toast of toasts)
            (toast as HTMLElement).style.pointerEvents = 'none';
        });
        await page.getByTitle('Change agent or story').click();
        const pressedAt = Date.now();
        await page
          .getByRole('button', { name: 'Awaiting Workspace', exact: true })
          .click();
        const number = index === 0 ? 720 : 729 + index;
        const actionForItem = () =>
          page.evaluate((issueNumber) => {
            const actions = (
              window as unknown as {
                acceptanceActions: {
                  id: string;
                  itemUrl?: string;
                  apiPath?: string;
                }[];
              }
            ).acceptanceActions;
            return (
              actions.find(
                (action) =>
                  action.apiPath === '/api/triage' &&
                  action.itemUrl?.endsWith(`/issues/${issueNumber}`),
              )?.id ?? null
            );
          }, number);
        await expect.poll(actionForItem).not.toBeNull();
        const id = await actionForItem();
        expect(id).not.toBeNull();
        presses.push({ id: id ?? '', pressedAt });
      }
      if (scenario === 'B2')
        expect(presses[6].pressedAt - blackholeAt).toBeLessThan(10000);
      await page.waitForTimeout(Math.max(0, blackholeAt + 10000 - Date.now()));
      blockNew = false;
      if (scenario === 'B2') for (const pair of pairs) pair.blocked = false;
      const restoredAt = Date.now();
      await expect
        .poll(
          () =>
            presses.filter(({ id }) => harness.actionArrivalAtById(id) !== null)
              .length,
          { timeout: 60000 },
        )
        .toBe(7);
      const delays = presses.map(
        ({ id, pressedAt }) =>
          (harness.actionArrivalAtById(id) ?? Infinity) -
          (scenario === 'B1' ? pressedAt : restoredAt),
      );
      for (const [index, delay] of delays.entries()) {
        expect(
          delay,
          `${scenario} action ${presses[index].id}, delays (ms): ${delays.join(', ')}`,
        ).toBeLessThanOrEqual(scenario === 'B1' ? 10000 : 5000);
      }
    } finally {
      await browser.close();
      for (const pair of pairs) {
        pair.client.destroy();
        pair.upstream.destroy();
      }
      await new Promise<void>((resolve) => relay.close(() => resolve()));
      await harness.stop();
    }
  });
}
