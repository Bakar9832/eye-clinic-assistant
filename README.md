# Eye Clinic Assistant

An AI assistant that books, moves and cancels appointments for a small eye clinic, tells patients when their results are ready, and hands anything medical, urgent or unclear to a real person.

The core idea: **the AI talks, the code decides.** The model can ask to book or cancel, but every business rule is enforced in the backend, every refusal is logged, and staff can change the rules from an admin panel without touching code.

> All patients, doctors and appointments in this project are made up.

## Demo

[![Watch the demo video](https://img.youtube.com/vi/KtpIvGZpo5M/hqdefault.jpg)](https://youtu.be/KtpIvGZpo5M)

▶️ **[Watch the demo video](https://youtu.be/KtpIvGZpo5M)** (1:49)

A live version is running for reviewers. Ask me for a tester login.

## What it does

**For patients**
- Chat with the assistant to book, move or cancel appointments, or ask "when is Dr Sana free?"
- Speak instead of typing: the speech becomes text in the message box, to check before sending
- Confirm bookings with one tap from an offer card the assistant shows in the chat
- See results once the doctor has recorded them, after a date-of-birth check
- Book without the assistant from a public calendar that shows free times only
- Sign up with an emailed code, log in with email and password, reset a forgotten password

**For clinic staff (`/admin`)**
- Schedule with "attention needed" badges for bookings made in urgent conversations
- Handoffs queue (urgent first) for call-backs and anything the assistant passed on
- Guardrails log: every blocked action, urgent symptom, stalled conversation and limit hit
- Settings: clinic hours, staff, appointment lengths, and the assistant's limits

## How the AI is kept safe

These rules live in code, not in the prompt, so the model cannot talk its way around them.

| Rule | Where it is enforced |
|---|---|
| The model never decides who the patient is. Identity comes from a signed, short-lived token, attached on the server. | MCP server |
| Booking rules (complete profile, one appointment per day, a limit on changes in a short window, no double booking) are checked for every booking, whether it comes from chat, the calendar or a button. | `BookingService` + a database exclusion constraint |
| Urgent eye symptoms are spotted before the model runs. The conversation is flagged and staff are alerted. | API guardrail, before the model call |
| The doctor's note never reaches the model. The assistant only sees an outcome code and shows the note as a card. | Tool design |
| Conversations that go round in circles are detected, and the patient is offered a call-back. | API guardrail |
| A daily cap stops the chat from running up model costs. When it is hit, patients can still book from the calendar. | API |
| Every refusal and every guardrail event is written to a log staff can review. | `guardrail_events` table |

Staff can tune the limits (appointments per day, changes per window, daily chat cap, stall threshold) from the Settings page.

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
5. The reply comes back with cards (booking offer, ticket, doctor's note, call-back) built by tools or the API, never written by the model.

### The agent's tools

`list_appointment_types` · `check_availability` · `propose_booking` · `book` · `reschedule` · `cancel` · `get_my_appointments` · `get_my_outcome` · `get_offers` · `request_callback` · `handoff_to_staff`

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
| API unit and database (Vitest) | 240 |
| API over HTTP against a real Postgres (Vitest + supertest) | 237 |
| Agent (pytest) | 31 |
| Web app (Vitest + Testing Library) | 115 |
| Browser end to end (Playwright) | 17 |

All of these run in GitHub Actions on every push.

### Evals

The agent is also tested on 66 scripted patient conversations across 15 categories (correct booking, rescheduling, urgent symptoms, medical advice it must refuse, out-of-scope requests, identity checks and more). Each case runs against the real API, the real agent and a real model.

Scoring is done by code that checks the database, so a case only passes if the agent actually did the right thing, not just said it. An LLM grader is used only to judge wording. Evals run on a local model through Ollama, so testing costs nothing in API usage.

## Running locally

Needs Node 24, Python 3.14, PostgreSQL (with `btree_gist`), Ollama and Mailpit.

```powershell
copy .env.example .env    # fill in the values (voice needs a free Groq key: GROQ_API_KEY)
cd api;   npm ci; npx prisma migrate deploy; npm run db:seed; cd ..
cd web;   npm ci; cd ..
cd agent; python -m venv .venv; .venv\Scripts\python -m pip install -e ".[dev]"; cd ..
```

Then start each part in its own terminal:

```powershell
mailpit
cd api;   npm run start:dev
cd agent; .venv\Scripts\python -m uvicorn eye_agent.app:create_app --factory --port 8001
cd web;   npm run dev
```

## Known limitations

- Hosted on free tiers, so the first request after a quiet period can take about a minute.
- The urgent-symptom check matches keywords and does not understand grammar ("I don't have sudden vision loss" still matches). This is deliberate: a false alarm is safer than a missed one.
- A small local model sometimes struggles with relative dates such as "next Tuesday morning".
- Not built yet: SMS and Telegram channels, streaming voice input and spoken replies.
- The voice rate limit is kept in the API's memory, so it starts again when the server restarts and would not be shared across several servers.
- Browser recordings (WebM) usually don't state their length, so for those the 60-second limit is enforced by the browser and the size limit, not by reading the file.

## Author

Built by **Muhammad Abu Bakar**, backend engineer.
[LinkedIn](https://www.linkedin.com/in/muhammad-abubakar98)