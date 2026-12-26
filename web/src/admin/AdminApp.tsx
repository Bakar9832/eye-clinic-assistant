import { useQueryClient } from '@tanstack/react-query';
import { CalendarDays, CalendarPlus, FlaskConical, Glasses, Inbox, ScrollText, Settings, ShieldCheck, Users, type LucideIcon } from 'lucide-react';
import { lazy, Suspense } from 'react';
import { NavLink, Navigate, Outlet, Route, Routes, useNavigate } from 'react-router';
import { api } from '../api/client';
import { useApp } from '../app-context';
import { LogoMark } from '../components/LogoMark';
import { NotFoundPage } from '../pages/NotFoundPage';
import { AdminLoginPage } from './AdminLoginPage';
import { AuditPage } from './AuditPage';
import { GlassesPage } from './GlassesPage';
import { GuardrailsPage } from './GuardrailsPage';
import { HandoffsPage } from './HandoffsPage';
import { NewBookingPage } from './NewBookingPage';
import { PatientPage } from './PatientPage';
import { PatientsPage } from './PatientsPage';
import { SchedulePage } from './SchedulePage';
import { SettingsPage } from './SettingsPage';
import { StaffSetupPage } from './StaffSetupPage';
import { allowed, useStaffMe } from './staff-api';

/** Loaded only for the engineers who may open it. */
const EvaluationsApp = lazy(() => import('../evaluations/EvaluationsApp'));

/**
 * The permission each section needs (any one of them). The list comes from the server's
 * map via /staff/me, and the API refuses the same things; this only hides what won't work.
 */
const SCHEDULE = ['schedule.view_all', 'schedule.view_own'];
const SECTIONS: { to: string; label: string; icon: LucideIcon; needs: string[] }[] = [
  { to: '/admin', label: 'Schedule', icon: CalendarDays, needs: SCHEDULE },
  { to: '/admin/patients', label: 'Patients', icon: Users, needs: ['patient.search'] },
  { to: '/admin/handoffs', label: 'Handoffs', icon: Inbox, needs: ['task.manage'] },
  { to: '/admin/guardrails', label: 'Guardrails', icon: ShieldCheck, needs: ['guardrails.view'] },
  { to: '/admin/glasses', label: 'Glasses', icon: Glasses, needs: ['glasses.manage'] },
  { to: '/admin/book', label: 'New booking', icon: CalendarPlus, needs: ['appointment.book_for_patient'] },
  { to: '/admin/settings', label: 'Settings', icon: Settings, needs: ['settings.manage'] },
  { to: '/admin/audit', label: 'Audit log', icon: ScrollText, needs: ['auditlog.view'] },
  { to: '/admin/evaluations', label: 'Evaluations', icon: FlaskConical, needs: ['evaluation.view'] },
];

export function AdminApp() {
  return (
    <Routes>
      <Route path="login" element={<AdminLoginPage />} />
      <Route path="setup" element={<StaffSetupPage />} />
      <Route element={<AdminLayout />}>
        <Route index element={<Home />} />
        <Route path="handoffs" element={<Only needs={['task.manage']}><HandoffsPage /></Only>} />
        <Route path="guardrails" element={<Only needs={['guardrails.view']}><GuardrailsPage /></Only>} />
        <Route path="glasses" element={<Only needs={['glasses.manage']}><GlassesPage /></Only>} />
        <Route path="book" element={<Only needs={['appointment.book_for_patient']}><NewBookingPage /></Only>} />
        <Route path="settings" element={<Only needs={['settings.manage']}><SettingsPage /></Only>} />
        <Route path="audit" element={<Only needs={['auditlog.view']}><AuditPage /></Only>} />
        <Route path="evaluations/*" element={<Only needs={['evaluation.view']}><Suspense fallback={<p className="text-ink-muted">Loading…</p>}><EvaluationsApp /></Suspense></Only>} />
        <Route path="patients" element={<Only needs={['patient.search']}><PatientsPage /></Only>} />
        <Route path="patients/:id" element={<Only needs={['patient.view_profile']}><PatientPage /></Only>} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

/** An engineer has no schedule: their first page is the evaluations. */
function Home() {
  const staff = useStaffMe();
  if (allowed(staff, 'evaluation.view') && !allowed(staff, ...SCHEDULE)) return <Navigate to="/admin/evaluations" replace />;
  return (
    <Only needs={SCHEDULE}>
      <SchedulePage />
    </Only>
  );
}

function AdminLayout() {
  const staff = useStaffMe();
  const { clinic } = useApp();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  if (staff === undefined) return <p className="p-6 text-ink-muted">Loading…</p>;
  if (staff === null) return <Navigate to="/admin/login" replace />;

  async function logout() {
    try {
      await api('/staff/auth/logout', { method: 'POST' });
    } catch {
      // A waking server or a lost connection: this browser still forgets the staff member.
    }
    queryClient.removeQueries({ queryKey: ['staff-me'] });
    navigate('/admin/login');
  }

  return (
    <div className="staff-area min-h-dvh bg-page lg:flex">
      {/*
        One set of elements for both layouts: clinic, sections, account. From lg up they stack
        in that order as a sidebar. Below lg they wrap as a header: `order` puts the account
        beside the clinic's name, and the sections, a full row wide, drop to a line of tabs.
      */}
      <header className="flex flex-wrap items-center gap-x-3 border-b border-line bg-white lg:sticky lg:top-0 lg:h-dvh lg:w-56 lg:shrink-0 lg:flex-col lg:flex-nowrap lg:items-stretch lg:border-r lg:border-b-0">
        <div className="flex items-center gap-2.5 py-3 pl-4 lg:py-5 lg:pr-4">
          <LogoMark />
          <span className="leading-tight">
            <span className="block font-semibold tracking-tight text-ink">{clinic?.name ?? 'Clinic'}</span>
            <span className="block text-xs text-ink-muted">Staff area</span>
          </span>
        </div>
        <nav className="order-last flex w-full gap-1 overflow-x-auto px-3 pb-2 lg:order-none lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-y-auto lg:pt-1">
          {SECTIONS.filter((s) => allowed(staff, ...s.needs)).map((s) => (
            <NavLink
              key={s.to}
              to={s.to}
              // Evaluations has pages of its own below it.
              end={s.to !== '/admin/evaluations'}
              className={({ isActive }) =>
                `flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 whitespace-nowrap ${isActive ? 'bg-accent-soft font-medium text-accent' : 'text-ink-muted hover:bg-slate-100 hover:text-ink'}`
              }
            >
              <s.icon aria-hidden className="size-4 shrink-0" />
              {s.label}
            </NavLink>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3 pr-4 text-sm lg:ml-0 lg:flex-col lg:items-stretch lg:border-t lg:border-line lg:p-4">
          <span className="leading-tight text-ink max-sm:hidden">
            {staff.displayName} <span className="text-ink-muted lg:block"><span className="lg:hidden">· </span>{staff.role.toLowerCase()}</span>
          </span>
          <button onClick={logout} className="btn-secondary px-3 py-1.5">
            Log out
          </button>
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl min-w-0 px-4 py-8 lg:flex-1">
        <Outlet />
      </main>
    </div>
  );
}

function Only({ needs, children }: { needs: string[]; children: React.ReactNode }) {
  const staff = useStaffMe();
  if (!staff) return null;
  return allowed(staff, ...needs) ? <>{children}</> : <p>This section is not available for your role.</p>;
}
