/**
 * Every case wipes its database first, so evals may only touch one made for them: "eval"
 * (or "test") in its name, and never the one the app itself uses.
 */
export function assertEvalDatabase(evalUrl: string, appUrl: string | undefined): void {
  const url = new URL(evalUrl);
  const name = decodeURIComponent(url.pathname.slice(1));
  const refuse = (why: string) => new Error(`Refusing to run evals on "${name}": ${why}`);
  if (!/eval|test/i.test(name)) throw refuse('EVAL_DATABASE_URL must be its own database with "eval" in the name.');
  if (!appUrl) return;
  const app = new URL(appUrl);
  // Compared by place, not as text: the same database can be written with other options.
  const place = (u: URL) => `${u.hostname}:${u.port || '5432'}${u.pathname}`.replace('127.0.0.1', 'localhost');
  if (place(app) === place(url)) throw refuse('it is the database in DATABASE_URL.');
}
