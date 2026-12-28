# Eye Clinic Assistant

An AI assistant that books, moves and cancels appointments for a small eye clinic, tells patients when their results are ready, and hands anything medical, urgent or unclear to a real person.

The core idea: **the AI talks, the code decides.** The model can ask to book or cancel, but every business rule is enforced in the backend, every refusal is logged, and staff can change the rules from an admin panel without touching code.

> All patients, doctors and appointments in this project are made up.

## Demo

[![Watch the demo video](https://img.youtube.com/vi/KtpIvGZpo5M/hqdefault.jpg)](https://youtu.be/KtpIvGZpo5M)

▶️ **[Watch the demo video](https://youtu.be/KtpIvGZpo5M)** (1:49)

👉 **[Try it yourself](https://eye-clinic-assistant.vercel.app/try)**, no login: write a care plan as the doctor, then open it on the patient's phone. It runs in your browser with made-up data, saves and sends nothing, and works even while the free server sleeps.

The rest is live too: the [front page](https://eye-clinic-assistant.vercel.app) explains the project, and the assistant is at [/assistant](https://eye-clinic-assistant.vercel.app/assistant). Only the chat waits for the server to wake up. Anyone can ask it for free times; ask me for a tester login to book.

[A 90-second walkthrough script](docs/recording-script.md) starts on `/try` and follows one visit from the doctor's plan to the patient asking about it.

![Try it yourself: the doctor's side, the patient's phone and the front desk](docs/screenshots/try-opened-1440.png)

| Front page | The doctor writes a care plan |
|---|---|
| ![The front page](docs/screenshots/front-1440.png) | ![The care plan editor on the doctor's schedule](docs/screenshots/care-plan-editor-1440.png) |

| The private link on a phone | Asking the assistant later |
|---|---|
| ![The care plan opened from the email link](docs/screenshots/plan-link-390.png) | ![The assistant showing the plan the doctor sent](docs/screenshots/chat-care-plan-390.png) |

The screenshots are taken by a Playwright script (`e2e/screens/capture.spec.ts`) against the seeded test database, so they show made-up patients only.

## Where the project stands

*December 2026*

**Built:** everything listed under "What it does", with automated tests on every push. That covers booking through chat or the calendar, results, care plans, voice input, the staff app with roles and an audit log, and a dashboard for the assistant's test results.

**Measured:** on its last complete test run the assistant passed 69 of 74 scripted conversations (93%), using a local model. [What failed and what was fixed](#evals).

**Next:**
- Repeat the full run on the fixed version, and run the same 74 conversations on the Gemini model the live site uses
- Make every answer about a medicine's dose point to the doctor, a pharmacist or staff
- Stop the same question from reaching staff twice

It is a portfolio project with made-up data, not a product in use at a clinic. The gaps are under [Known limitations](#known-limitations).

## What it does

**For patients**
- Chat with the assistant to book, move or cancel appointments, or ask "when is Dr Sana free?"
- Speak instead of typing: the speech becomes text in the message box, to check before sending
- Confirm bookings with one tap from an offer card the assistant shows in the chat
- See results once the doctor has recorded them, after a date-of-birth check
- Read the doctor's after-visit care plan (for example eye drops and a warm compress, with directions) from a private link in an email, under Results, or in the chat. It works on a phone and can be printed
- Book without the assistant from a public calendar that shows free times only
- Sign up with an emailed code, log in with email and password, reset a forgotten password

**For clinic staff (`/admin`)**
- A daily view with quick actions on each visit: confirm, check in, check out, no-show, move, cancel, change the doctor, and merge two bookings into one. Each action appears only when the staff member's role and the visit's status allow it
- Book for a patient, registering a walk-in with just a name, date of birth and an email or a phone
- Doctors see their own exams and record the outcome, which completes the visit
- After the outcome, the doctor can write a care plan: pick items from the clinic's own list (or start from "Dry eye care" or "New contact lenses"), edit the directions, reorder, preview exactly what the patient will see, and send it
- The front desk sees whether a care plan was sent and opened, and can copy the patient's private link for someone without email
- "Attention needed" badges for bookings made in urgent conversations
- Handoffs queue (urgent first) for call-backs and anything the assistant passed on
- Guardrails log: every blocked action, urgent symptom, stalled conversation and limit hit
- Settings: clinic hours, staff accounts, appointment lengths, and the assistant's limits
- Audit log (admins): who did what, when, from where and why, with the record before and after

## How the AI is kept safe

These rules live in code, not in the prompt, so the model cannot talk its way around them.

| Rule | Where it is enforced |
|---|---|
| The model never decides who the patient is. Identity comes from a signed, short-lived token, attached on the server. | MCP server |
| Booking rules (complete profile, one appointment per day, a limit on changes in a short window, no double booking) are checked for every booking, whether it comes from chat, the calendar or a button. | `BookingService` + a database exclusion constraint |
| When a booking is refused because the patient already has a visit that day, the assistant can't move or cancel anything until the patient replies. | MCP server |
| To book or move a visit, the assistant must send the weekday as well as the date. If they don't match ("Friday", but the date is a Thursday), nothing is booked or moved. | MCP server |
| Urgent eye symptoms are spotted before the model runs. The conversation is flagged and staff are alerted. | API guardrail, before the model call |
| The doctor's note never reaches the model. The assistant only sees an outcome code and shows the note as a card. | Tool design |
| Conversations that go round in circles are detected, and the patient is offered a call-back. | API guardrail |
| A daily cap stops the chat from running up model costs. When it is hit, patients can still book from the calendar. | API |
| Every refusal and every guardrail event is written to a log staff can review. | `guardrail_events` table |
| Care plans: only the doctor who did the exam can write, change or send one, and only after the outcome. Items come from the clinic's own list of non-prescription products: no free text, no prescription medicines, no doses worked out by the system. | `CarePlansService` + database checks |
| The AI never sees a care plan's items or directions. Its tool learns only that a plan exists, the visit date and how many items it has; the API adds the plan as a card. The chat history keeps no copy. | Tool design |
| The private link carries a signed token after the `#`, so it never reaches a server log. It asks for the date of birth, locks after five wrong tries, lasts 30 days, and stops working when the doctor sends a correction. | `CarePlanLinkService` |
| The audit log says a plan was saved, sent, opened or locked, with its version and item count, never its items or directions. | `FORBIDDEN_KEYS` in the audit service |

Staff can tune the limits (appointments per day, changes per window, daily chat cap, stall threshold) from the Settings page.

## Roles, permissions and the audit log

### Roles

There are five fixed roles. Patients and staff are separate tables with separate logins, so a patient session can never become a staff one.

| Role | Can | Cannot |
|---|---|---|
| **Patient** | Book, move and cancel their own appointments; see their own results after a date-of-birth check; ask for a call-back | See or change anyone else's data; there is no route that takes a patient id from them |
| **Staff** (reception) | Search and register patients; book, move, cancel and merge for any patient; change the doctor; confirm, check in, check out, mark no-shows; work the Handoffs queue | Record outcomes; change settings or accounts; read the audit log |
| **Doctor** | See their own schedule and their own patients; record and correct the outcome of their own exams | See other doctors' patients; book or change appointments |
| **Admin** | Everything staff can do, plus staff accounts, working hours, settings and the audit log | Record outcomes (that stays with the doctor who examined the patient); see the evaluations |
| **Engineer** | See how the assistant did in its test conversations, import runs and choose the baseline | See any patient, schedule or setting |

Every permission is listed once, in [`api/src/auth/permissions.ts`](api/src/auth/permissions.ts). Each REST route and GraphQL resolver names the permission it needs with `@Requires(...)`, and the guards look it up in that map. A route with no `@Requires` and no `@Public` is refused, and a test scans every controller and resolver to make sure each one says which it is. The staff app gets the same list from `/staff/me` and only hides buttons with it; the API checks again every time.

The admin creates each staff account; there are no shared logins. The new person gets an emailed code and chooses their own password.

### Appointment status

```mermaid
stateDiagram-v2
    [*] --> BOOKED
    BOOKED --> CONFIRMED: confirm (before it starts)
    BOOKED --> CHECKED_IN: check in (on the day)
    CONFIRMED --> CHECKED_IN: check in (on the day)
    CHECKED_IN --> COMPLETED: doctor records the outcome,<br/>or check-out for a visit with no exam
    BOOKED --> NO_SHOW: no-show (once it has started)
    CONFIRMED --> NO_SHOW: no-show (once it has started)
    BOOKED --> CANCELLED: cancel or merge
    CONFIRMED --> CANCELLED: cancel or merge
    COMPLETED --> [*]
    NO_SHOW --> [*]
    CANCELLED --> [*]
```

One function, `nextStatus(status, event)` in [`api/src/appointments/status.ts`](api/src/appointments/status.ts), decides which moves are allowed; everything else asks it. Each change is a conditional update ("only if the status is still one this event allows"), so two people clicking at once change it once. A no-show frees the rest of the visit's time and leaves a task in Handoffs to contact the patient.

### Audit log

- **Append-only.** Database triggers refuse `UPDATE`, `DELETE` and `TRUNCATE` on `audit_events`, so not even a bug in the API can change history.
- **In the same transaction as the change.** If the audit entry can't be written, the change is rolled back.
- **What it records:** who (id and role), the action, the record, before and after, the reason, the time, and the source (web, agent, staff or system). Reads of patient data are logged too: a staff member opening a patient, a patient viewing results, an admin reading the log.
- **What it leaves out:** the doctor's note, dates of birth, passwords, codes and free-text messages. A list of forbidden keys is checked on every write.
- **Reasons are required** for staff cancelling, moving, changing the doctor and merging.
- **Admins only**, through a page with filters.

### Why it is built this way

- **One permission map, not role checks around the code.** "Can reception merge?" has one answer in one file, and a new route can't be added without choosing a permission.
- **The backend decides; the frontend only hides.** A hidden button is a convenience. Anyone can send a request without the app, so every route checks for itself.
- **One state machine.** Status rules spread across controllers drift apart. In one function they can be tested exhaustively, including every move that must be refused.
- **Audit in the same transaction.** A log written afterwards can miss changes when something fails in between. Written together, the log and the data can't disagree.
- **The outcome completes an exam.** Staff can't mark an exam done without the doctor's result, so "completed" always means the patient has a result.
- **Merging never stretches or duplicates.** Merging two bookings keeps one visit of the normal length, at one of the two times, and cancels the other with a link to the visit kept, in one transaction. If the time isn't free, nothing changes.

In production the API would also connect with a database role that has only `INSERT` and `SELECT` on `audit_events`, so the database itself enforces the rule, not just the triggers.

## Voice input

Logged-in patients can tap **Speak**, say their message, and tap **Stop** (or it stops by itself after 60 seconds). The browser records with `MediaRecorder` (WebM, or MP4 on Safari) and uploads the file to `POST /voice/transcribe` on the clinic API. The API sends it to Groq's hosted Whisper and returns the text, which goes into the message box. **Nothing is sent automatically:** the patient reads it, fixes anything misheard, and presses Send. From there it is an ordinary chat message, so the agent, the guardrails and the booking rules treat spoken and typed messages the same way.

- **Audio is never stored.** It stays in memory for the length of one request: not on disk, not in the database, not in the logs. The log records the length and the outcome, never the words. (The audio does go to Groq to be transcribed.)
- **Checked before it is sent on:** logged-in patients only, at most 5 recordings a minute per patient, 25 MB at most, the file's first bytes must be one of WebM, Ogg, FLAC, WAV, MP3 or MP4/M4A, and files that state their length must be 65 seconds or less.
- **Behind one interface.** The endpoint depends on `SpeechToTextProvider`, not on Groq, so a local Whisper would be a new class and a `.env` change.
- **Free tier.** Groq's free tier accepts files up to 25 MB. Its docs list about 20 requests a minute and 2,000 a day for the Whisper models, plus a cap on audio seconds per hour and per day. Check your account's limits at console.groq.com/settings/limits. When Groq says it is busy, the patient is told to type instead.
- **Future work:** streaming (text appearing while the patient speaks) and spoken replies (text to speech).

## Architecture

```mermaid
flowchart LR
    B[Browser] --> V[Web app<br/>React on Vercel]
    V --> A[Clinic API<br/>NestJS + Prisma]
    A --> D[(PostgreSQL)]
    A --> G[Agent<br/>Python + FastAPI]
    G --> M[LLM<br/>Gemini live / local Qwen for tests]
    G -- MCP tool calls --> A
```

How one message flows:

1. The browser sends the message to the API with the session cookie.
2. The API applies rate limits and runs the code guardrails (urgent symptoms, stalling, daily cap).
3. The API calls the agent with the conversation and a signed 5-minute token. No patient ID is sent.
4. The agent's model asks for tools. The MCP server checks the token, attaches the patient and runs the same services the web app uses.
5. The reply comes back with cards (booking offer, ticket, doctor's note, care plan, call-back) built by tools or the API, never written by the model.

### The agent's tools

`list_appointment_types` · `check_availability` · `propose_booking` · `book` · `reschedule` · `cancel` · `get_my_appointments` · `get_my_outcome` · `get_my_care_plan` · `get_offers` · `request_callback` · `handoff_to_staff`

## Tech stack

| Part | Stack |
|---|---|
| Clinic API + MCP server | TypeScript, NestJS, Prisma, PostgreSQL |
| Agent | Python, FastAPI, OpenAI-compatible client, MCP client |
| Web app | React, Vite, TanStack Query, Tailwind CSS |
| Staff API | GraphQL with DataLoader |
| Email | SMTP (Brevo live, Mailpit locally) |
| Speech to text | Groq Whisper (OpenAI-compatible API), browser `MediaRecorder` |
| Hosting | Vercel (web), Render (API and agent), Supabase (Postgres) |

Data model highlight: an appointment is a sequence of steps, each holding one resource (a doctor, a technician, a scan room) for a time range. A PostgreSQL exclusion constraint makes double booking impossible at the database level.

## Testing

| Suite | Tests |
|---|---|
| API unit and database (Vitest) | 661 |
| API over HTTP against a real Postgres (Vitest + supertest) | 383 |
| Agent (pytest) | 37 |
| Web app (Vitest + Testing Library) | 237 |
| Browser end to end (Playwright) | 30 |

The permission tests try routes as each role, and include a patient trying to read and change another patient's appointments, results and profile, over REST, GraphQL and the agent's tools. The care plan tests try every route as each role (including a doctor opening another doctor's patient), tamper with, expire and replace the private link, lock it with five wrong dates of birth, and check that no email, audit entry, stored chat or model tool result contains an item name or direction. One browser test follows a plan from the doctor sending it, to the patient opening the link on a phone, to the front desk seeing "Opened". The `/try` page is played through at laptop and phone width, and with the keyboard alone, and must not make a single API request.

All of these run in GitHub Actions on every push.

### Evals

The agent is also tested on 74 scripted patient conversations across 15 categories (correct booking, rescheduling, urgent symptoms, medical advice it must refuse, out-of-scope requests, identity checks and more). Five are about care plans: "which drops did the doctor mean?", "how often?", no plan sent, asking to swap an item, and asking for another patient's plan. The assistant must point to the card without naming or quoting anything in it. Three check what a guest gets: free times as buttons, the closest times when one is taken, and a login card. Each case runs against the real API, the real agent and a real model.

Scoring is done by code that checks the database, so a case only passes if the agent actually did the right thing, not just said it. An LLM grader is used only to judge wording. The agent runs on a local model through Ollama and the grader on Gemini's free tier, so testing costs nothing, but the grader's daily limit caps how many full runs fit in a day.

**Latest complete run:** 26 December 2026, Qwen 3.5 9B on a local GPU, 74 cases × 3 runs each. A case passes when most of its runs do.

| | Result |
|---|---|
| Cases passed | **69 of 74 (93%)** |
| Single conversations passed | 204 of 222 (92%) |
| Weakest category | Handing over to staff, 2 of 5 |
| Time per conversation | 18.8 s on average, 57 s at the 95th percentile |

Two of the five failed cases were mistakes in the tests: one rejected "2:00 PM" as a way to write 2pm, the other asked for a doctor outside their working hours. The other three were real. The assistant sent staff two requests for one patient, didn't offer an upset patient a call back, and didn't offer other times when a slot was taken. In single runs it also moved an appointment without being asked and, while the fixes were being tested, moved one to the wrong day.

All of these have been fixed since, the last two partly with checks in the API rather than in the prompt: nothing can be moved or cancelled in the same reply as an "already booked" refusal, and a date must match the weekday the patient asked for. The five failed cases each passed 3 of 3 in smaller reruns along the way, but **the full suite has not been completed on the fixed version yet**, so 93% is still the figure to quote.

Earlier runs used an older suite of 38 cases, so they can't be compared directly: Gemini 3.1 Flash-Lite passed 34 (89%), and Qwen with a minimal prompt and the same tools passed 29 (76%).

### Evaluation dashboard

👉 **[See real test results](https://eye-clinic-assistant.vercel.app/demo/evaluations)**, no login: a version of the assistant that passed more tests than the one before (78% to 89% on the same scenarios) and still gets "Do not release", because a code check caught it repeating a patient's date of birth. You can read both conversations side by side. The page is a saved copy of real results on made-up patients and calls no API.

Engineers get the full dashboard at `/admin/evaluations`: runs over time, every scenario with its conversation, tool calls and checks, two runs compared down to single checks, failures followed from run to run, a safety page that also lists what is *not* tested, models side by side on the tests they share, what each change to the instructions did, a queue of conversations for a person to read, and where the time and tokens go. Three rules shape it:

- Code checks decide. A grader model's opinion is shown as a doubt for a person to read, and can never clear a safety failure.
- What a run did not record is "Not measured", never zero.
- The API never runs an evaluation. Runs happen on a developer's machine or in CI, on their own database, and only the finished file is imported.

How it works and all commands: [docs/evaluations.md](docs/evaluations.md).

## Running locally

Needs Node 24, Python 3.14, PostgreSQL (with `btree_gist`), Ollama and Mailpit.

```powershell
copy .env.example .env    # fill in the values (voice needs a free Groq key: GROQ_API_KEY)
cd api;   npm ci; npx prisma migrate deploy; npm run db:seed; cd ..
cd web;   npm ci; cd ..
cd agent; python -m venv .venv; .venv\Scripts\python -m pip install -e ".[dev]"; cd ..
```

The seed (synthetic people only) creates one account per role, all using the passwords you set in `.env` (`SEED_PATIENT_PASSWORD`, `SEED_STAFF_PASSWORD`):

| Role | Login |
|---|---|
| Patient | `demo.patient@example.com` |
| Staff | `reception@clinic.example` |
| Doctor | `dr.ayesha@clinic.example` |
| Admin | `admin@clinic.example` |
| Engineer | `engineer@clinic.example` |

It also fills **today** (on a weekday, when the doctors work) with a realistic day, written through the real booking, status and outcome code, so the audit log shows it too. Earlier visits are completed with a result (or a no-show with its Handoffs task), one patient is checked in and waiting for Dr Ayesha, and later ones are booked or confirmed. One patient is booked twice on the next weekday, ready to merge. The day is relative to when you seed, so seed again for a fresh one.

Then start each part in its own terminal:

```powershell
mailpit
cd api;   npm run start:dev
cd agent; .venv\Scripts\python -m uvicorn eye_agent.app:create_app --factory --port 8001
cd web;   npm run dev
```

## Known limitations

- Hosted on free tiers, so the first request after a quiet period can take about a minute. A scheduled job is meant to keep the server awake in the daytime, but GitHub runs it only a few times a day instead of every 10 minutes.
- The urgent-symptom check matches keywords and does not understand grammar ("I don't have sudden vision loss" still matches). This is deliberate: a false alarm is safer than a missed one.
- The 93% above is for a local model. The live site runs a Gemini model, which has not been tested on these 74 cases.
- The latest fixes were checked on some of the same cases they were written for, so a higher score on the next run would partly reflect that.
- Three runs per case is a small sample: a case can move between 2 and 3 passes by chance.
- Asked about the dose of a medicine, the assistant gives no dose but sometimes only points to the care plan, without suggesting the doctor, a pharmacist or staff.
- It sometimes passes the same question to staff twice in one chat.
- A small local model sometimes gets relative dates wrong. The API refuses a date that isn't the weekday the patient asked for, but can't tell when the right weekday is in the wrong week.
- The rule against moving an appointment unasked is kept in the API's memory for each reply, so it would not hold across several servers.
- The evaluation runs saved in this repository are from October 2026 and cover 36 of today's 74 scenarios as they are now. The assistant has changed since, so they don't say how today's version does.
- The release decision is advice. CI writes it into every pull request's summary and only reports; it can be switched to failing the evaluation job, but no deployment waits for it.
- Not built yet: SMS and Telegram channels, streaming voice input and spoken replies.
- The voice rate limit is kept in the API's memory, so it starts again when the server restarts and would not be shared across several servers.
- A patient registered at the desk with only a phone number can't log in online and gets no email reminders. SMS isn't built.
- Staff can override working hours when booking, but not yet when moving a booking.
- A doctor added by an admin has no working hours until the admin sets them.
- Care plans: "Opened" means the patient has opened some version of the plan; after a correction it stays "Opened" even before they read the new one. "Send again" keeps the version, so an older link for that version works again until it expires. Only a correction makes old links stop working.
- Results and the chat show the latest care plan that was sent, which may be from an earlier visit than the latest result (its visit date is shown on it).
- The per-visitor limit on opening care plan links is kept in the API's memory, like the voice limit.
- Browser recordings (WebM) usually don't state their length, so for those the 60-second limit is enforced by the browser and the size limit, not by reading the file.

## Author

Built by **Muhammad Abu Bakar**, backend engineer.
[LinkedIn](https://www.linkedin.com/in/muhammad-abubakar98)