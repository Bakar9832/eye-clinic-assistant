import { Eye } from 'lucide-react';

/** The clinic's mark: an eye in an accent-coloured rounded square. Decorative; the link around it is named. */
export function LogoMark({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const box = size === 'sm' ? 'size-7 rounded-md' : 'size-9 rounded-lg';
  return (
    <span aria-hidden className={`grid shrink-0 place-items-center bg-accent text-white shadow-sm ${box}`}>
      <Eye className={size === 'sm' ? 'size-4' : 'size-5'} strokeWidth={2.25} />
    </span>
  );
}
