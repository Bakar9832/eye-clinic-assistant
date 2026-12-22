import type { ReactNode } from 'react';

/** A phone outline around part of the app at a phone's width. */
export function PhoneFrame({ children }: { children: ReactNode }) {
  return <div className="rounded-[2.75rem] border-[10px] border-ink bg-ink shadow-md">{children}</div>;
}
