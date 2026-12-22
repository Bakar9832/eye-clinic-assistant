/**
 * A ?next= value, only if it's an address on this site. "//other.site" and "/\\other.site"
 * also start with a slash, but browsers read them as another website.
 */
export function localPath(next: string | null): string | null {
  return next && /^\/(?![/\\])/.test(next) ? next : null;
}
