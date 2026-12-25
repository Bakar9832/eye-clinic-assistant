// The design system's guarantees: readable colours, and a named home link.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { screen } from '@testing-library/react';
import { mockApi, renderApp } from './test/render';

// Read from disk: Vitest doesn't load CSS files (an import of one is empty).
const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
const token = (name: string) => {
  const hex = css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, 'i'))?.[1];
  if (!hex) throw new Error(`No colour token --color-${name}`);
  return hex;
};
const color = (name: string) => (name === 'white' ? '#ffffff' : token(name));

/** WCAG 2 relative luminance and contrast ratio. */
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Text colour on background colour: every pair the components use for normal-size text.
const PAIRS: [text: string, background: string][] = [
  ['ink', 'page'],
  ['ink', 'white'],
  ['ink-muted', 'page'],
  ['ink-muted', 'white'],
  ['ink-muted', 'surface'],
  ['ink-muted', 'accent-soft'],
  ['slate-500', 'white'],
  ['slate-500', 'page'],
  ['accent', 'white'],
  ['accent', 'page'],
  ['accent', 'accent-soft'],
  ['white', 'accent'],
  ['white', 'accent-hover'],
  ['danger', 'danger-soft'],
  ['warning', 'warning-soft'],
  ['success', 'success-soft'],
];

describe('the design system', () => {
  it.each(PAIRS)('CT1. %s text on %s is at least 4.5:1 (WCAG AA)', (text, background) => {
    expect(contrast(color(text), color(background))).toBeGreaterThanOrEqual(4.5);
  });

  it('CT2. the header logo is a named link to the home page', async () => {
    mockApi({});
    renderApp('/my');
    const home = await screen.findByRole('link', { name: 'Demo Eye Clinic, home' });
    expect(home).toHaveAttribute('href', '/');
  });
});
