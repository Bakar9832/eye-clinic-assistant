# Deploying the live demo (free tiers)

```
Browser ──► Vercel (web app; passes /auth /me /chat /clinic /availability /appointment-types /staff /health on)
                 │
                 ▼
            Render: eye-clinic-api (NestJS) ──► Supabase Postgres (session pooler)
                 │  ▲ MCP tools
                 ▼  │
            Render: eye-clinic-agent-us (FastAPI, Oregon) ──► Gemini API
```

The API is in Singapore next to the database: a booking makes dozens of queries, and from
Pakistan each round trip to Supabase takes about 200 ms. The agent is in **Oregon**: on
2026-12-03 Gemini refused every request from the Singapore agent with 400 "User location is
not supported for the API use" (Google places some of Render's Singapore addresses in a
country it doesn't serve). Render can't move a service between regions, so the agent was
recreated as `eye-clinic-agent-us` and the API's `AGENT_URL` pointed at it. The agent calls
the API only a few times per turn, so the distance adds little.

**Why Vercel passes API paths on instead of the browser calling Render directly:** the
browser then sees one site, so the login cookies are first-party (`SameSite=Lax`, no CORS
setup), and the CSRF rule (state-changing requests must be JSON) keeps working unchanged.

## 1. Database (Supabase)

Use the **Session pooler** connection string (Supabase → Connect → Session pooler). The
direct `db.<project>.supabase.co` address is IPv6-only on the free plan, which neither most
home networks nor Render's free plan can reach.

Migrations run on every API start (`prisma migrate deploy`), so the schema needs no manual
step. To fill the database with the demo's fake data, run the seed once **from your own
machine**, pointed at Supabase (it refuses to run with `NODE_ENV=production`, and it
**deletes all clinic data first**, so never run it again once people use the demo):

```powershell
cd api
$env:DATABASE_URL = "<the session pooler string>"
npx prisma migrate deploy
npx prisma db seed
Remove-Item Env:DATABASE_URL
```

### Passwords on the live database

The seed gives every made-up patient `SEED_PATIENT_PASSWORD` and every staff member
`SEED_STAFF_PASSWORD` (both from your `.env`). A database seeded before passwords existed
has none: set them one account at a time, without wiping anything. The password is read from
the environment, so it stays out of your shell history:

```powershell
cd api
$env:DATABASE_URL = "<the session pooler string>"
$env:NEW_PASSWORD = "<a password, at least 8 characters>"
npm run set-password -- staff admin@clinic.example
npm run set-password -- patient demo.patient@example.com
Remove-Item Env:NEW_PASSWORD, Env:DATABASE_URL
```

### Demo accounts and demo data

Three accounts testers can log in with, all made up: `hina.malik@example.com` (patient),
`sana.tariq@example.com` (Dr Sana) and `zara.siddiqui@example.com` (front desk, at `/admin`).

**Once**, after deploying (the API adds the new columns when it starts), and again whenever
you want a new password. This also moves accounts made with the old `mail.co` addresses,
which were on a real domain, and logs them out. If the clinic's care plan item list is
empty (a database older than care plans), it adds the standard one. The password is typed at a prompt, so it
isn't saved in your PowerShell history. Use a long one: the front desk account can see
every patient on the site.

```powershell
cd api
$env:DATABASE_URL = "<the session pooler string>"
$env:DEMO_ACCOUNTS_PASSWORD = [Net.NetworkCredential]::new('', (Read-Host "Demo password" -AsSecureString)).Password
npm run demo-accounts
npm run demo-day
Remove-Item Env:DEMO_ACCOUNTS_PASSWORD, Env:DATABASE_URL
```

**Every day you show the demo** (it needs no password):

```powershell
cd api
$env:DATABASE_URL = "<the session pooler string>"
npm run demo-day
Remove-Item Env:DATABASE_URL
```

`demo-day` fills today for Dr Sana (two finished visits, one patient checked in, two later
ones), gives the demo patient a past result with a care plan and one upcoming visit, and
leaves one open call-back in Handoffs. Good to know:

- It is safe to run again: it finds its own rows by their `demo_key` and adds only what is
  missing. It never deletes anything or changes anyone else's data, and it leaves its own
  visits alone once a tester has cancelled or moved them.
- It fills one day. The next day's schedule is empty until you run it again; that run also
  completes yesterday's demo visits that nobody finished.
- Dr Sana works weekends too, so the demo works on any day. The public calendar therefore
  offers short follow-ups with her on Saturdays and Sundays.
- Run in the evening (clinic time), the "later" visits are already past on the clock.
- Audit entries carry the time you ran it and the source SYSTEM.
- The API never emails reserved test domains (`example.com`, `.example`, `.test`,
  `.invalid`), so no demo message can reach a real person.

Staff can't sign up or reset their own password (their addresses are made up); this script
is how it's done. Patients sign up on the site with an emailed code, so **sign-up needs real
email** (the SMTP settings below).

## 2. API and agent (Render)

1. Render → **New → Blueprint** → connect the GitHub repo. Render reads `render.yaml` and
   creates both services (`eye-clinic-api`, `eye-clinic-agent-us`) on the free plan.
2. It asks for every value marked `sync: false` (table below). Make one long random string
   for `AGENT_SERVICE_KEY` and use it in **both** services:
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
3. After the first deploy, each service has a URL. Set the API's `AGENT_URL` to the
   agent's URL and the agent's `CLINIC_API_URL` to the API's URL, then redeploy both.

## 3. Web app (Vercel)

1. Vercel → **Add New → Project** → the same repo, **Root Directory `web`**. `web/vercel.json`
   sets the build (`npm run build`, output `dist`).
2. Render adds a suffix when a name is taken (this demo got `https://eye-clinic-api-3frf.onrender.com`). Put the API's real URL
   in `web/vercel.json` (eight lines) and push.
3. One environment variable, `PROXY_SHARED_SECRET` (Production), the same value as the API's. The edge middleware (`web/middleware.ts`) uses it to sign the visitor's address on API requests. A change needs a redeploy.
4. Check after a deploy: `/health/ip` through the site answers `{"verified":true}`; on the API host directly it answers `false`.

## Environment variables

**API** (`eye-clinic-api` on Render; locally from the root `.env`):

| Variable | Live demo | Purpose |
|---|---|---|
| `DATABASE_URL` | Supabase session pooler string (secret) | The database. |
| `NODE_ENV` | `production` | Secure cookies, no GraphQL introspection or GraphiQL, seed refuses to run. |
| `PROXY_SHARED_SECRET` | secret, same as Vercel's | The API trusts the visitor address from the web app's edge middleware only with this. Requests without it (the API host called directly) share one "unverified" address for the per-IP limits. Empty locally. |
| `TRUST_PROXY_HOPS` | `2` | Only used when `PROXY_SHARED_SECRET` is empty: how many proxies to trust for the visitor's IP. Counting hops doesn't work behind Vercel, Cloudflare and Render (the number varies), hence the secret. `0` locally. |
| `AUTH_SECRET` | generated by Render | Keys the hashes of login codes and session tokens. |
| `AGENT_TOKEN_SECRET` | generated by Render | Signs the 5-minute tokens the agent uses for one chat turn. |
| `CARE_PLAN_TOKEN_SECRET` | generated by Render | Signs the 30-day private care plan links. Changing it breaks every link already sent. |
| `PUBLIC_WEB_URL` | the web app's Vercel URL | The start of each care plan link in emails and "Copy link". Required in production. |
| `AGENT_SERVICE_KEY` | secret, same as the agent's | Proves to the agent that a request comes from the API. |
| `AGENT_URL` | the agent's Render URL | Where the API sends chat turns. |
| `SMTP_HOST` | `smtp-relay.brevo.com` | Email server (sign-up and reset codes). Empty = emails are written to the log instead. |
| `SMTP_PORT` | `2525` | Render's free plan blocks the usual mail ports (25, 465, 587); Brevo also listens on 2525. |
| `SMTP_SECURE` | `false` | `true` only for port 465. |
| `SMTP_USER`, `SMTP_PASSWORD` | Brevo's SMTP login and SMTP key (secret) | Brevo → SMTP & API → SMTP. |
| `EMAIL_FROM` | `Eye Clinic <a sender you verified in Brevo>` | Sender of clinic emails. Brevo refuses senders it hasn't verified. |
| `NOTIFICATIONS_EVERY_SECONDS` | `0` | How often reminders are sent; `0` = off (demo addresses are fake). |
| `RETENTION_EVERY_HOURS` | `24` | How often old chats, codes and sessions are deleted. |
| `PORT` | set by Render | The port to listen on (default 3000). |
| `NODE_VERSION` | `24` | Render's Node version. |

**Agent** (`eye-clinic-agent-us`, Oregon):

| Variable | Live demo | Purpose |
|---|---|---|
| `LLM_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta/openai/` | Any OpenAI-compatible API. Ollama locally: `http://localhost:11434/v1`. |
| `LLM_API_KEY` | your Gemini key (secret) | `ollama` for Ollama. |
| `LLM_MODEL` | `gemini-3.5-flash-lite` | `qwen3.5-9b-16k` for the local model. |
| `LLM_FALLBACK_MODEL` | `gemini-3.1-flash-lite` | Tried when the main model keeps failing (overload, rate limit). |
| `LLM_REASONING_EFFORT` | **unset** | `none` turns a thinking model's reasoning off (local Qwen). Gemini 3.5 Flash-Lite refuses `none` with a 400, which isn't retried. |
| `LLM_TIMEOUT_SECONDS` | `20` | How long one model call may take. Keep it well under the API's 45 s turn limit, or a hanging model uses the whole turn and the fallback is never tried. |
| `AGENT_SERVICE_KEY` | secret, same as the API's | See above. |
| `CLINIC_API_URL` | the API's Render URL | Where the agent reaches the MCP tools (`/mcp`). |
| `AGENT_PROMPT` | unset (`full`) | `minimal` is the evals' baseline prompt. |
| `PYTHON_VERSION` | `3.14.3` | Render's Python version. |

**Local only** (development and tests, root `.env`): `SEED_PATIENT_PASSWORD` and
`SEED_STAFF_PASSWORD` (the seed's passwords), `TEST_DATABASE_URL` (wiped by the tests;
its name must contain "test"), `EVAL_DATABASE_URL`, `EVAL_MAX_LLM_CALLS_PER_MINUTE`,
`EVAL_GRADER_BASE_URL`, `EVAL_GRADER_API_KEY`, `EVAL_GRADER_MODEL`, `CLINIC_API_URL`.
`SUPABASE_*` lines in `.env` are notes; the code reads only `DATABASE_URL`.

## Free-tier limits

- **Render** puts a free service to sleep after 15 minutes without traffic; waking takes
  about a minute, and the first chat message after a quiet spell wakes both services.
  The reminder and clean-up jobs only run while the API is awake. 750 free hours a month are
  shared by both services.
- **Supabase** pauses a free project after a week without activity (resume it in the dashboard).
- **Gemini's** free tier allows a limited number of requests a day per model.
