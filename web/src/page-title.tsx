import { useEffect } from 'react';
import { matchPath, useLocation } from 'react-router';

/** The front page keeps the title in index.html, which link previews and search engines read. */
const FRONT_PAGE = 'Eye Clinic Assistant: the front desk that remembers what the doctor said';

const TITLES: [pattern: string, title: string][] = [
  ['/try', 'Try it yourself'],
  ['/demo/evaluations', 'How the assistant is tested'],
  ['/assistant', 'Chat with the assistant'],
  ['/calendar', 'Book an appointment'],
  ['/my', 'My appointments'],
  ['/results', 'Results'],
  ['/profile', 'Your details'],
  ['/login', 'Log in'],
  ['/plan', 'Your care plan'],
  ['/admin', 'Schedule · Staff'],
  ['/admin/login', 'Staff login'],
  ['/admin/setup', 'Set your password · Staff'],
  ['/admin/patients', 'Patients · Staff'],
  // Not the patient's name: titles stay in the browser's history.
  ['/admin/patients/:id', 'Patient · Staff'],
  ['/admin/handoffs', 'Handoffs · Staff'],
  ['/admin/guardrails', 'Guardrails · Staff'],
  ['/admin/glasses', 'Glasses · Staff'],
  ['/admin/book', 'New booking · Staff'],
  ['/admin/settings', 'Settings · Staff'],
  ['/admin/audit', 'Audit log · Staff'],
  ['/admin/evaluations/*', 'Evaluations · Staff'],
];

export function titleOf(pathname: string): string {
  if (pathname === '/') return FRONT_PAGE;
  const found = TITLES.find(([pattern]) => matchPath(pattern, pathname));
  return `${found ? found[1] : 'Page not found'} · Eye Clinic Assistant`;
}

/** Keeps the browser tab's title in step with the address. */
export function PageTitle() {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = titleOf(pathname);
  }, [pathname]);
  return null;
}
