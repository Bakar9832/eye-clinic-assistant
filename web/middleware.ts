// Vercel Routing Middleware: runs at Vercel's edge, before the vercel.json rewrites pass
// API requests on to Render. Not part of the browser bundle.
//
// Behind Vercel, Cloudflare and Render, the API can't count proxies to find the visitor's
// address (the number varies). So the first hop says it, signed: x-visitor-ip is the
// address Vercel saw, and x-proxy-secret proves the request came through here. Both
// always overwrite whatever the browser sent. The API trusts x-visitor-ip only when the
// secret matches (PROXY_SHARED_SECRET, the same value on Vercel and on Render).

import { ipAddress } from '@vercel/functions';
import { next } from '@vercel/functions/middleware';

export const VISITOR_IP_HEADER = 'x-visitor-ip';
export const PROXY_SECRET_HEADER = 'x-proxy-secret';
/**
 * On the response, for checking the live setup: "on" when this request was signed, else
 * "off: no-secret" or "off: no-address" (what was missing). Never the secret or the address.
 */
export const SIGNING_HEADER = 'x-edge-signing';

/** The API paths (the same list as the vercel.json rewrites). */
export const API_PATHS = ['auth', 'me', 'chat', 'clinic', 'availability', 'appointment-types', 'staff', 'health', 'voice', 'care-plan'];

export const config = {
  // One pattern, not a list: with a list, Vercel registered only the first entry
  // (/auth), so /chat and /health were never signed (seen on the 2026-12-03 deploy).
  // Pages and files are left alone. A plain string: Vercel reads this config without
  // running the file (VI4 checks it against API_PATHS).
  matcher: '/(auth|me|chat|clinic|availability|appointment-types|staff|health|voice|care-plan)(/.*)?',
};

/**
 * `env` is for tests only. Live, the secret is read as `process.env.PROXY_SHARED_SECRET`
 * written out in full: Vercel fills in only variables the code names, so reading it
 * from the whole `process.env` object found nothing (live showed "off: no-secret").
 */
export default function middleware(request: Request, env?: Record<string, string | undefined>) {
  const headers = new Headers(request.headers);
  // Never pass on what a browser claims.
  headers.delete(VISITOR_IP_HEADER);
  headers.delete(PROXY_SECRET_HEADER);
  const secret = env ? env.PROXY_SHARED_SECRET : process.env.PROXY_SHARED_SECRET;
  const ip = ipAddress(request);
  const signing = Boolean(secret && ip);
  if (signing) {
    headers.set(VISITOR_IP_HEADER, ip!);
    headers.set(PROXY_SECRET_HEADER, secret!);
  }
  // next(), not rewrite(request.url): "carry on, with these request headers", so the
  // vercel.json rewrite to Render still applies. (rewrite() to the same URL didn't pass
  // the headers on: /health/ip saw none on the 2026-12-03 deploys.)
  const status = signing ? 'on' : `off: ${secret ? 'no-address' : 'no-secret'}`;
  return next({ request: { headers }, headers: { [SIGNING_HEADER]: status } });
}
