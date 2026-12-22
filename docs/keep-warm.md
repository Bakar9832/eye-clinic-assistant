# Keep-warm (working note)

Render's free instances sleep after 15 minutes without traffic and take about a minute to
wake. The API and the agent are separate services, so a visitor can hit two cold starts.

## The endpoint

`GET /health/warm` on the Clinic API (through the web app's domain or the API's own).

- Hitting it wakes the API. The API then calls the agent's existing `GET /health` with a
  5 s limit (`AGENT_PING_TIMEOUT_MS`), which wakes the agent. A cold agent won't answer
  in 5 s; that's fine, the request has already started it.
- Answers `200 { "api": "ok", "agent": "ok" | "waking" }` with `Cache-Control: no-store`.
  Never a 5xx because the agent is slow.
- No login, no database reads or writes, no audit entry, never the model (no Gemini
  quota used), and it doesn't count toward the chat rate limit, the daily chat cap or
  any guardrail counter. Tests: `api/test/health.e2e-spec.ts`.
- The web app's status dot uses the same endpoint: green only when both are `ok`.

## The plan

A scheduled GitHub Actions workflow (`.github/workflows/keep-warm.yml`) calls the
endpoint **every 10 minutes**, comfortably under the 15-minute sleep timer. The URL is the
repository variable `KEEP_WARM_URL`, not in the code. Actions minutes are free for a public
repository. Known quirks: GitHub can run scheduled jobs late at busy times (a service may
then sleep briefly), and it pauses schedules in a repository with no activity for 60 days.

**European afternoons and US working hours**, 11 hours a day (11:00–21:59 UTC), because
the free plan has 750 instance hours a month for the whole workspace, shared by both
services:

| Schedule | Hours per month (2 services, 31 days) |
|---|---|
| Always on | about 1,490: over the limit |
| 11 h a day | about 680: leaves room for visits outside the window |

What the window means locally (the schedule itself never changes with the clocks):

| Place | Summer | Winter |
|---|---|---|
| Berlin | 13:00–24:00 | 12:00–23:00 |
| London | 12:00–23:00 | 11:00–22:00 |
| New York | 07:00–18:00 | 06:00–17:00 |
| California | 04:00–15:00 | 03:00–14:00 |

So it misses the end of the working day on the US West Coast. `/try` and the front page don't
need the server at all, so they work at any hour.

Outside the window the services sleep as before, and the web app shows "Waking up the
assistant" while they start.
