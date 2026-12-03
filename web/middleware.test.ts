import middleware, { API_PATHS, config, SIGNING_HEADER } from './middleware';

/** What the middleware asks Vercel to forward: the request headers after its changes. */
function forwarded(res: Response) {
  const keys = (res.headers.get('x-middleware-override-headers') ?? '').split(',').filter(Boolean);
  return Object.fromEntries(keys.map((k) => [k, res.headers.get(`x-middleware-request-${k}`)]));
}
// Vercel sets x-real-ip to the visitor's address (ipAddress() reads it).
const visit = (headers: Record<string, string> = {}) =>
  new Request('https://site.example/chat', { method: 'POST', headers: { 'x-real-ip': '203.0.113.7', ...headers } });

describe('the edge middleware signs the visitor address for the API', () => {
  it('VI1. with the secret set: forwards the visitor address and the secret, and carries on (no rewrite)', () => {
    const res = middleware(visit(), { PROXY_SHARED_SECRET: 's3cret' });
    expect(forwarded(res)).toMatchObject({ 'x-visitor-ip': '203.0.113.7', 'x-proxy-secret': 's3cret' });
    expect(res.headers.get('x-middleware-next')).toBe('1');
    expect(res.headers.get('x-middleware-rewrite')).toBeNull();
  });

  it('VI5. the response says whether the request was signed, and never carries the secret', () => {
    const on = middleware(visit(), { PROXY_SHARED_SECRET: 's3cret' });
    expect(on.headers.get(SIGNING_HEADER)).toBe('on');
    expect(middleware(visit(), {}).headers.get(SIGNING_HEADER)).toBe('off: no-secret');
    const noAddress = new Request('https://site.example/chat', { method: 'POST' });
    expect(middleware(noAddress, { PROXY_SHARED_SECRET: 's3cret' }).headers.get(SIGNING_HEADER)).toBe('off: no-address');
    // Only the forwarded-request copy holds the secret; no plain response header does.
    const plain = [...on.headers].filter(([k]) => !k.startsWith('x-middleware-request-'));
    expect(plain.map(([, v]) => v).join(' ')).not.toContain('s3cret');
  });

  it('VI2. what a browser sends in those headers is thrown away, never passed on', () => {
    const res = middleware(visit({ 'x-visitor-ip': '1.2.3.4', 'x-proxy-secret': 'guess' }), { PROXY_SHARED_SECRET: 's3cret' });
    expect(forwarded(res)).toMatchObject({ 'x-visitor-ip': '203.0.113.7', 'x-proxy-secret': 's3cret' });

    const unset = forwarded(middleware(visit({ 'x-visitor-ip': '1.2.3.4', 'x-proxy-secret': 'guess' }), {}));
    expect(unset).not.toHaveProperty('x-visitor-ip');
    expect(unset).not.toHaveProperty('x-proxy-secret');
  });

  it('VI3. other headers (cookies, content type) pass through unchanged', () => {
    const res = middleware(visit({ cookie: 'session=abc', 'content-type': 'application/json' }), { PROXY_SHARED_SECRET: 's3cret' });
    expect(forwarded(res)).toMatchObject({ cookie: 'session=abc', 'content-type': 'application/json' });
  });

  it('VI4. one matcher pattern covers every API path and nothing else', () => {
    expect(config.matcher).toBe(`/(${API_PATHS.join('|')})(/.*)?`);
    const matches = (path: string) => new RegExp(`^${config.matcher}$`).test(path);
    for (const path of ['/auth/login', '/me', '/me/appointments', '/chat', '/chat/c1/book', '/clinic', '/availability', '/appointment-types', '/staff/graphql', '/health/ip']) {
      expect(matches(path), path).toBe(true);
    }
    for (const path of ['/', '/my', '/calendar', '/results', '/profile', '/login', '/admin/settings', '/assets/index.js', '/authors', '/mex']) {
      expect(matches(path), path).toBe(false);
    }
  });

  it('VI6. without a test env, the secret comes from process.env.PROXY_SHARED_SECRET', () => {
    vi.stubEnv('PROXY_SHARED_SECRET', 'from-process');
    try {
      const res = middleware(visit());
      expect(forwarded(res)).toMatchObject({ 'x-proxy-secret': 'from-process' });
      expect(res.headers.get(SIGNING_HEADER)).toBe('on');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
