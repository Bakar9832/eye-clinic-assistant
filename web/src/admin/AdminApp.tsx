import { useQueryClient } from '@tanstack/react-query';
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

/**
 * The permission each section needs (any one of them). The list comes from the server's
 * map via /staff/me, and the API refuses the same things; this only hides what won't work.
 */
const SCHEDULE = ['schedule.view_all', 'schedule.view_own'];
const SECTIONS: { to: string; label: string; needs: string[] }[] = [
  { to: '/admin', label: 'Schedule', needs: SCHEDULE },
  { to: '/admin/patients', label: 'Patients', needs: ['patient.search'] },
  { to: '/admin/handoffs', label: 'Handoffs', needs: ['task.manage'] },
  { to: '/admin/guardrails', label: 'Guardrails', needs: ['guardrails.view'] },
  { to: '/admin/glasses', label: 'Glasses', needs: ['glasses.manage'] },
  { to: '/admin/book', label: 'New booking', needs: ['appointment.book_for_patient'] },
  { to: '/admin/settings', label: 'Settings', needs: ['settings.manage'] },
  { to: '/admin/audit', label: 'Audit log', needs: ['auditlog.view'] },
];

export function AdminApp() {
  return (
    <Routes>
      <Route path="login" element={<AdminLoginPage />} />
      <Route path="setup" element={<StaffSetupPage />} />
      <Route element={<AdminLayout />}>
        <Route index element={<Only needs={SCHEDULE}><SchedulePage /></Only>} />
        <Route path="handoffs" element={<Only needs={['task.manage']}><HandoffsPage /></Only>} />
        <Route path="guardrails" element={<Only needs={['guardrails.view']}><GuardrailsPage /></Only>} />
        <Route path="glasses" element={<Only needs={['glasses.manage']}><GlassesPage /></Only>} />
        <Route path="book" element={<Only needs={['appointment.book_for_patient']}><NewBookingPage /></Only>} />
        <Route path="settings" element={<Only needs={['settings.manage']}><SettingsPage /></Only>} />
        <Route path="audit" element={<Only needs={['auditlog.view']}><AuditPage /></Only>} />
        <Route path="patients" element={<Only needs={['patient.search']}><PatientsPage /></Only>} />
        <Route path="patients/:id" element={<Only needs={['patient.view_profile']}><PatientPage /></Only>} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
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
    <div className="min-h-screen bg-page">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4">
          <LogoMark />
          <span className="font-semibold tracking-tight whitespace-nowrap text-ink">{clinic?.name ?? 'Clinic'}</span>
          <span className="rounded-full border border-accent-line bg-accent-soft px-2.5 py-0.5 text-xs font-medium text-accent">Staff</span>
          <span className="ml-auto flex items-center gap-3 text-sm">
            <span className="hidden text-ink sm:inline">
              {staff.displayName} <span className="text-ink-muted">· {staff.role.toLowerCase()}</span>
            </span>
            <button onClick={logout} className="btn-secondary px-3 py-1.5">
              Log out
            </button>
          </span>
        </div>
        <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-3 pb-2">
          {SECTIONS.filter((s) => allowed(staff, ...s.needs)).map((s) => (
            <NavLink
              key={s.to}
              to={s.to}
              end
              className={({ isActive }) =>
                `rounded-lg px-3 py-1.5 text-sm whitespace-nowrap ${isActive ? 'bg-accent-soft font-medium text-accent' : 'text-ink-muted hover:bg-slate-100 hover:text-ink'}`
              }
            >
              {s.label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-8">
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
