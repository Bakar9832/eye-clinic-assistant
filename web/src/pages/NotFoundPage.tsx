import { Link } from 'react-router';
import { LogoMark } from '../components/LogoMark';

/** Any address the app doesn't know, patient or staff side. Needs no login and no API. */
export function NotFoundPage() {
  return (
    <main className="mx-auto max-w-xl space-y-5 px-4 py-16">
      <LogoMark />
      <h1 className="text-3xl">Page not found</h1>
      <p className="text-ink-muted">There is nothing at this address. The link may be old or mistyped.</p>
      <div className="flex flex-wrap gap-3">
        <Link to="/" className="btn-primary min-h-11">
          Go to the front page
        </Link>
        <Link to="/assistant" className="btn-secondary min-h-11">
          Open the assistant
        </Link>
      </div>
    </main>
  );
}
