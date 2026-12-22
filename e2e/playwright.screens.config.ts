// Screenshots for design review and the README, not tests: the same real app, API, seeded
// database and stand-in agent as the browser tests. Kept out of `npm test`.
//
//   npx playwright test -c playwright.screens.config.ts
//   $env:SCREENS_DIR = 'C:\some\folder'   (default: docs/screenshots)
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({ ...base, testDir: './screens', retries: 0, reporter: 'list' });
