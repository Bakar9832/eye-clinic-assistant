import { lazy, Suspense } from 'react';
import { Outlet, Route, Routes } from 'react-router';
import { AdminApp } from './admin/AdminApp';
import { AppProvider } from './app-context';
import { Layout } from './components/Layout';
import { CalendarPage } from './pages/CalendarPage';
import { CarePlanLinkPage } from './pages/CarePlanLinkPage';
import { ChatPage } from './pages/ChatPage';
import { FrontPage } from './pages/FrontPage';
import { LoginPage } from './pages/LoginPage';
import { MyAppointmentsPage } from './pages/MyAppointmentsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ProfilePage } from './pages/ProfilePage';
import { ResultsPage } from './pages/ResultsPage';
import { TryPage } from './pages/TryPage';
import { PageTitle } from './page-title';

// Loaded only when opened: it brings its own data, saved test results.
const DemoEvaluationsPage = lazy(() => import('./evaluations/DemoEvaluationsPage'));

export function App() {
  return (
    <>
      <PageTitle />
      <Routes>
        {/* Played in the browser alone: outside AppProvider, which asks the API who and where we are. */}
        <Route path="try" element={<TryPage />} />
        <Route path="demo/evaluations" element={<Suspense fallback={<p className="p-6 text-ink-muted">Loading…</p>}><DemoEvaluationsPage /></Suspense>} />
        <Route
          element={
            <AppProvider>
              <Outlet />
            </AppProvider>
          }
        >
          {/* The staff area has its own login and layout. */}
          <Route path="admin/*" element={<AdminApp />} />
          {/* The care plan link from the email: its own plain page, for phones and printing. */}
          <Route path="plan" element={<CarePlanLinkPage />} />
          {/* What the product is, for someone who just got the link. Never waits for the API. */}
          <Route index element={<FrontPage />} />
          <Route element={<Layout />}>
            {/* Not /chat: that address belongs to the API's chat routes (proxy, rewrites, edge). */}
            <Route path="assistant" element={<ChatPage />} />
            <Route path="calendar" element={<CalendarPage />} />
            <Route path="my" element={<MyAppointmentsPage />} />
            <Route path="results" element={<ResultsPage />} />
            <Route path="profile" element={<ProfilePage />} />
            <Route path="login" element={<LoginPage />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </>
  );
}
