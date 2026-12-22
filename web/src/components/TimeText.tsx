import { useApp } from '../app-context';
import { formatTime, zoneLabel } from '../time/zones';

/** A moment in clinic time, plus the viewer's time when their zone differs. Tabular digits, so times line up. */
export function TimeText({ iso, compact = false, large = false, zone }: { iso: string; compact?: boolean; large?: boolean; zone?: string }) {
  const { clinic, viewerZone } = useApp();
  // `zone` lets a page show times before the clinic's details arrive (the front page's samples).
  const clinicZone = zone ?? clinic?.timezone;
  if (!clinicZone) return null;
  const t = formatTime(iso, clinicZone, viewerZone);

  if (compact) {
    // For slot buttons: just the clinic time, with the viewer's under it if different.
    return (
      <span className="flex flex-col leading-tight tabular-nums">
        <span>{t.clinicTime}</span>
        {t.viewer && <span className={large ? 'text-[1.125rem] opacity-85' : 'text-xs text-slate-500'}>{t.viewer} yours</span>}
      </span>
    );
  }
  return (
    <span className="tabular-nums">
      <span className="font-medium">{t.clinic}</span>
      {t.viewer && (
        <span className="text-slate-500">
          {' '}
          clinic time ({zoneLabel(clinicZone)}) · {t.viewer} your time ({zoneLabel(viewerZone)})
        </span>
      )}
    </span>
  );
}
