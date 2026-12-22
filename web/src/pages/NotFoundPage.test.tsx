import { screen } from '@testing-library/react';
import { mockApi, renderApp } from '../test/render';

describe('unknown addresses', () => {
  it.each(['/nope', '/calendar/nope', '/admin/nope', '/admin/patients/p1/nope'])('NF1. %s says "Page not found" with ways on, without a login', async (path) => {
    mockApi({ 'GET /staff/me': { status: 401, body: { error: 'UNAUTHENTICATED', reasons: [] } } });
    renderApp(path);
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the front page' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Open the assistant' })).toHaveAttribute('href', '/assistant');
  });
});
