import type { AppointmentStatus } from '../../api/types';
import { CarePlanBadge } from '../../admin/CarePlanForm';
import { STATUS_STYLE, statusWord } from '../../admin/SchedulePage';
import type { CarePlanWord } from '../../admin/staff-api';
import { LogoMark } from '../../components/LogoMark';
import { SAMPLE_VISIT } from './samples';

const VISITS: { time: string; patient: string; type: string; doctor: string; carePlan?: CarePlanWord; status: AppointmentStatus }[] = [
  { time: '8:30 AM', patient: 'Bilal Sheikh', type: 'Follow-up visit', doctor: 'Dr Hamza', carePlan: 'OPENED', status: 'COMPLETED' },
  { time: '9:15 AM', patient: 'Kamran Shah', type: 'Eye scan', doctor: 'Technician', status: 'NO_SHOW' },
  { time: '9:45 AM', patient: 'Nadia Hussain', type: 'Contact lens fitting', doctor: 'Dr Bilal', status: 'CHECKED_IN' },
  { time: '10:30 AM', patient: 'Amina Yousaf', type: 'Routine eye test', doctor: 'Dr Ayesha', status: 'CONFIRMED' },
  { time: '11:45 AM', patient: 'Faisal Iqbal', type: 'Routine eye test', doctor: 'Dr Ayesha', status: 'BOOKED' },
];

const HANDOFFS: { patient: string; said: string; next: string; urgent?: boolean }[] = [
  {
    patient: 'Rukhsana Bibi',
    said: 'Wrote "sudden blurry patch in my left eye".',
    next: 'Told to go to emergency care now. Staff alerted.',
    urgent: true,
  },
  {
    patient: 'Usama Riaz',
    said: 'Asked what an eye pressure reading means.',
    next: 'The doctor will call back. The assistant gave no answer.',
  },
  { patient: 'Sobia Anwar', said: 'Wants a visit on Saturday, and none are free.', next: 'The front desk will call to find a time.' },
];

/** The staff screen on an ordinary morning: a still picture of the schedule and the handoffs, not the app itself. */
export function DeskDay() {
  return (
    <section id="desk" aria-labelledby="desk-title" className="py-16">
      <div className="mx-auto w-full max-w-6xl px-5 sm:px-8">
        <h2 id="desk-title" className="text-3xl">
          The front desk's day
        </h2>
        <div inert className="card mt-10 overflow-hidden">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-3 sm:px-5">
            <LogoMark size="sm" />
            <span className="font-bold">Schedule</span>
            <span className="text-ink-muted">{SAMPLE_VISIT.toFormat('cccc d LLLL')}</span>
            <span className="text-sm text-ink-muted sm:ml-auto">{VISITS.length} visits</span>
          </div>
          <div className="grid lg:grid-cols-[minmax(0,1fr)_21rem]">
            <table className="w-full self-start text-left">
              <thead className="text-sm text-ink-muted">
                <tr className="border-b border-line">
                  <th className={CELL}>Time</th>
                  <th className={CELL}>Patient</th>
                  <th className={`${CELL} max-md:hidden`}>Visit</th>
                  <th className={`${CELL} max-md:hidden`}>Care plan</th>
                  <th className={CELL}>Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {VISITS.map((v) => (
                  <tr key={v.time} className="align-top">
                    <td className={`${CELL} whitespace-nowrap tabular-nums`}>{v.time}</td>
                    <td className={CELL}>
                      <span className="font-medium">{v.patient}</span>
                      <span className="block text-sm text-ink-muted md:hidden">{v.type}</span>
                    </td>
                    <td className={`${CELL} max-md:hidden`}>
                      {v.type}
                      <span className="block text-sm text-ink-muted">{v.doctor}</span>
                    </td>
                    <td className={`${CELL} max-md:hidden`}>{v.carePlan && <CarePlanBadge word={v.carePlan} />}</td>
                    <td className={CELL}>
                      <span className={`rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap ${STATUS_STYLE[v.status]}`}>{statusWord(v.status)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="space-y-3 border-line bg-surface p-4 max-lg:border-t sm:p-5 lg:border-l">
              <p className="font-bold">Passed to a person</p>
              {HANDOFFS.map((h) => (
                <div key={h.patient} className="rounded-lg border border-line bg-white p-3">
                  <p className="flex items-center justify-between gap-2 font-medium">
                    {h.patient}
                    {h.urgent && <span className="rounded-md bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger">Urgent</span>}
                  </p>
                  <p className="mt-1">{h.said}</p>
                  <p className="mt-1 text-sm text-ink-muted">{h.next}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
        <p className="mt-3 text-sm text-ink-muted">Made-up patients. The front desk sees that a care plan was sent, never what it says.</p>
      </div>
    </section>
  );
}

const CELL = 'px-3 py-3 font-normal first:pl-4 last:pr-4 sm:first:pl-5';
