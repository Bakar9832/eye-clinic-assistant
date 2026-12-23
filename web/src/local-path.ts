/**
 * A ?next= value, only if it's an address on this site. "//other.site" and "/\\other.site"
 * also start with a slash, but browsers read them as another website.
 */
export function localPath(next: string | null): string | null {
  return next && /^\/(?![/\\])/.test(next) ? next : null;
}

/**
 * Router state on a link from the chat to the login page, handed back to the chat after the
 * login. Only then does a guest's chat move to the account: a login from anywhere else says
 * nothing about who wrote it.
 */
export const FROM_CHAT = { fromChat: true };
export const isFromChat = (state: unknown) => (state as typeof FROM_CHAT | null)?.fromChat === true;
