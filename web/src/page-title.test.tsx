import { readFileSync } from 'node:fs';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { titleOf } from './page-title';
import { mockApi, renderApp } from './test/render';

describe('browser tab titles', () => {
  it('PT1. each page has its own, and it follows the visitor from page to page', async () => {
    mockApi({});
    renderApp('/try');
    expect(document.title).toBe('Try it yourself · Eye Clinic Assistant');
    await userEvent.click(screen.getByRole('link', { name: 'Eye Clinic Assistant, home' }));
    expect(document.title).toBe(titleOf('/'));
  });

  it('PT2. every address in the app has a title, and no patient name is in one', () => {
    for (const file of ['src/App.tsx', 'src/admin/AdminApp.tsx']) {
      const prefix = file.includes('admin') ? '/admin/' : '/';
      const paths = [...readFileSync(file, 'utf8').matchAll(/<Route path="([^"*]+)"/g)].map((m) => prefix + m[1]);
      expect(paths.length).toBeGreaterThan(5);
      for (const path of paths) expect(titleOf(path.replace(':id', '123')), path).not.toContain('Page not found');
    }
    expect(titleOf('/admin/patients/123')).toBe('Patient · Staff · Eye Clinic Assistant');
    expect(titleOf('/nope')).toBe('Page not found · Eye Clinic Assistant');
  });

  it("PT3. the front page's title is the one in index.html", () => {
    expect(readFileSync('index.html', 'utf8')).toContain(`<title>${titleOf('/')}</title>`);
  });

  it('PT4. search engines are told not to list the care plan page, by the page and by the host', async () => {
    mockApi({});
    const { unmount } = renderApp('/plan');
    await waitFor(() => expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex'));
    unmount();
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
    const { headers } = JSON.parse(readFileSync('vercel.json', 'utf8')) as { headers: unknown };
    expect(headers).toEqual([{ source: '/plan', headers: [{ key: 'X-Robots-Tag', value: 'noindex' }] }]);
  });
});
