import { expect, test } from '@playwright/test';

test('shows the V2 console heading at the app root', async ({ page }) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
  });
  await page.goto('./');

  await expect(
    page.getByRole('heading', { name: 'TDPM Console V2' }),
  ).toBeVisible();
});
