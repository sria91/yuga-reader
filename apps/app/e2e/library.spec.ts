import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('library loads with empty state on web', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
  await expect(page.getByText('Your library is empty')).toBeVisible();
  await expect(page.getByText(/^web · web/)).toBeVisible();
});

test('library has no accessibility violations', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
