import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// How long findBy and waitFor keep looking. The default second is too short on a slow or busy machine.
configure({ asyncUtilTimeout: 5_000 });

// jsdom has no scrollIntoView. Current Chrome and Edge return a Promise from smooth
// scrolling, so the stand-in does too: code that leaks that Promise out of a React
// effect (which crashes the real page) then fails in tests as well.
Element.prototype.scrollIntoView = vi.fn(() => Promise.resolve()) as unknown as Element['scrollIntoView'];

// jsdom has no matchMedia or element scrolling either. Nothing matches: a small screen, no preferences.
window.matchMedia = ((media: string) => ({ media, matches: false })) as unknown as typeof window.matchMedia;
Element.prototype.scrollTo = () => {};

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});
