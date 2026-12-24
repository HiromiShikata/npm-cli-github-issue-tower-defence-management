import { expect, type Page, test } from '@playwright/test';

const prepareStoredVersion = async (page: Page) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
    localStorage.setItem(
      'tdpm-console-v2-comment-fold-settings',
      JSON.stringify({ oldestCount: 4, latestCount: 7 }),
    );
    localStorage.setItem(
      'tdpm-console-v2-awaiting-owner-list-visibility-settings',
      JSON.stringify({ showExecutiveSummaryAndActionButton: false }),
    );
  });
};

const openProject = async (page: Page) => {
  await page.goto('/v2/projects/acme/todo-by-human');
  await expect(
    page.getByRole('button', { name: 'Open max settings' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Open max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/settings$/);
};

test('opens, edits, saves, and closes max settings from a project screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 412, height: 800 });
  await prepareStoredVersion(page);
  await page.goto('/v2/projects/acme/todo-by-human');
  const openSettingsButton = page.getByRole('button', {
    name: 'Open max settings',
  });
  await expect(openSettingsButton).toBeVisible();
  const openSettingsButtonBox = await openSettingsButton.boundingBox();
  const consoleTabsBox = await page
    .getByRole('navigation', { name: 'Console tabs' })
    .boundingBox();
  if (!openSettingsButtonBox || !consoleTabsBox) {
    throw new Error(
      'Could not measure the max settings button and Console tabs',
    );
  }
  expect(openSettingsButtonBox.y).toBeGreaterThanOrEqual(0);
  expect(
    openSettingsButtonBox.y + openSettingsButtonBox.height,
  ).toBeLessThanOrEqual(consoleTabsBox.y);
  await openProject(page);

  const dialog = page.getByRole('dialog', { name: 'Max settings' });
  await expect(dialog).toHaveAttribute('title', 'Max settings');
  await expect(
    dialog.getByRole('switch', {
      name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
    }),
  ).toBeVisible();
  await expect(
    dialog.getByRole('switch', {
      name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
    }),
  ).toHaveAttribute('aria-checked', 'false');
  await expect(dialog.getByRole('heading', { name: 'Comments' })).toBeVisible();
  await expect(dialog.getByRole('spinbutton', { name: 'Oldest' })).toHaveValue(
    '4',
  );
  await expect(dialog.getByRole('spinbutton', { name: 'Latest' })).toHaveValue(
    '7',
  );

  await dialog
    .getByRole('switch', {
      name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
    })
    .click();
  await dialog.getByRole('spinbutton', { name: 'Oldest' }).fill('12 comments');
  await dialog.getByRole('spinbutton', { name: 'Latest' }).fill('0');

  const pendingRequests: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') pendingRequests.push(request.method());
  });
  const redrawDuration = page.evaluate(() => {
    return new Promise<number>((resolve) => {
      const saveButton = document.querySelector<HTMLButtonElement>(
        '[aria-label="Save max settings"]',
      );
      if (!saveButton) throw new Error('Save max settings button not found');
      let pressedAt = 0;
      saveButton.addEventListener(
        'click',
        () => {
          pressedAt = performance.now();
        },
        true,
      );
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[role="dialog"]')) {
          requestAnimationFrame(() => {
            observer.disconnect();
            resolve(performance.now() - pressedAt);
          });
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
  });
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await dialog.getByRole('button', { name: 'Save max settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Max settings' })).toHaveCount(
    0,
  );
  expect(await redrawDuration).toBeLessThanOrEqual(50);
  expect(pendingRequests).toEqual([]);
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/todo-by-human$/);
  await expect
    .poll(() =>
      page.evaluate(() => ({
        commentFold: localStorage.getItem(
          'tdpm-console-v2-comment-fold-settings',
        ),
        visibility: localStorage.getItem(
          'tdpm-console-v2-awaiting-owner-list-visibility-settings',
        ),
      })),
    )
    .toEqual({
      commentFold: JSON.stringify({ oldestCount: 12, latestCount: 0 }),
      visibility: JSON.stringify({ showExecutiveSummaryAndActionButton: true }),
    });

  await page.getByRole('link', { name: 'Awaiting Owner' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/prs$/);
  await page.getByRole('button', { name: 'Open max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/settings$/);
  await page.getByRole('button', { name: 'Close max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/prs$/);
  await page.goBack();
  await expect(page.getByRole('dialog', { name: 'Max settings' })).toHaveCount(
    0,
  );

  await page.getByRole('link', { name: 'Awaiting Owner' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/prs$/);
  await page.getByRole('button', { name: 'Open max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/settings$/);
  await page.getByRole('button', { name: 'Save max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/prs$/);
  await page.goBack();
  await expect(page.getByRole('dialog', { name: 'Max settings' })).toHaveCount(
    0,
  );

  await openProject(page);
  await dialog.getByRole('spinbutton', { name: 'Oldest' }).fill('99');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/todo-by-human$/);

  await openProject(page);
  await dialog.getByRole('spinbutton', { name: 'Latest' }).fill('88');
  await page.goBack();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/todo-by-human$/);

  await openProject(page);
  await dialog.getByRole('button', { name: 'Close max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/todo-by-human$/);
});

test('closes direct settings URLs to the project todo-by-human screen', async ({
  page,
}) => {
  await prepareStoredVersion(page);
  await page.goto('/v2/projects/acme/settings');
  await expect(
    page.getByRole('dialog', { name: 'Max settings' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/todo-by-human$/);
});

test('keeps max settings open and reports a storage failure', async ({
  page,
}) => {
  await prepareStoredVersion(page);
  await page.addInitScript(() => {
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function setItem(key, value) {
      if (key.startsWith('tdpm-console-v2-')) {
        throw new DOMException('storage is unavailable', 'QuotaExceededError');
      }
      originalSetItem.call(this, key, value);
    };
  });
  await openProject(page);
  await page.getByRole('button', { name: 'Save max settings' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Max settings' }),
  ).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText('Failed to save settings');
});
