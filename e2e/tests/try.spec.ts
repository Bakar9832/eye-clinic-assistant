// The public "Try it yourself" page, played through in a real browser with no server behind it.

import { expect, test } from '@playwright/test';

const sizes = { laptop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const;

for (const [size, viewport] of Object.entries(sizes)) {
  test.describe(`/try, ${size}`, () => {
    test.use({ viewport });

    test(`E22. from the doctor's quick start to the opened plan, without one API request (${size})`, async ({ page }) => {
      // Anything that is not the page's own code, styles or fonts.
      const others: string[] = [];
      page.on('request', (r) => {
        if (!['document', 'script', 'stylesheet', 'font', 'image', 'websocket'].includes(r.resourceType())) others.push(`${r.method()} ${r.url()}`);
      });
      await page.goto('/try');

      await page.getByRole('button', { name: 'Dry eye care' }).click();
      await page.getByLabel('Directions for Eyelid cleansing wipes').fill('Every morning, before your coffee.');
      await page.getByRole('button', { name: 'Preview and send' }).click();
      await page.getByRole('button', { name: 'Send to patient' }).click();

      // On a phone the page moves on to the patient's phone by itself.
      const heading = page.getByRole('heading', { name: "The patient's phone" });
      await expect(heading).toBeInViewport();
      await expect(heading).toBeFocused();
      const desk = page.getByRole('region', { name: 'The front desk' });
      await expect(desk).toContainText('Care plan sent');

      await page.getByRole('button', { name: 'Open your care plan' }).click();
      await expect(page.getByText('14 March 1988')).toBeInViewport();
      await page.getByLabel('Date of birth', { exact: true }).fill('1988-03-14');
      await page.getByRole('button', { name: 'Show my care plan' }).click();
      await expect(page.getByRole('article', { name: 'Care plan' })).toContainText('Every morning, before your coffee.');
      await expect(desk).toContainText('Care plan opened');
      await expect(page.getByText('the AI saw none of it')).toBeVisible();

      // Nothing sticks out sideways.
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(others).toEqual([]);
    });
  });
}

test('E23. /try works with the keyboard alone', async ({ page }) => {
  await page.goto('/try');
  /** Tab until the focused element has this name, then Enter. */
  const press = async (name: string) => {
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim());
      if (focused === name) return page.keyboard.press('Enter');
    }
    throw new Error(`Never reached "${name}" with Tab`);
  };
  await press('Dry eye care');
  await press('Preview and send');
  await press('Send to patient');
  await expect(page.getByRole('heading', { name: "The patient's phone" })).toBeFocused();
  await press('Open your care plan');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Date of birth', { exact: true })).toBeFocused();
  // The field follows the computer's own order of day and month, so try one, then the other.
  const birth = page.getByLabel('Date of birth', { exact: true });
  await page.keyboard.type('14031988');
  if ((await birth.inputValue()) !== '1988-03-14') {
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('03141988');
  }
  await expect(birth).toHaveValue('1988-03-14');
  await press('Show my care plan');
  await expect(page.getByText('the AI saw none of it')).toBeVisible();
  await press('Start again');
  await expect(page.getByText('No new messages')).toBeVisible();
});
