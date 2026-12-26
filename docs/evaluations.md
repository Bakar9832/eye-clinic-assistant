# Evaluations

How the assistant is tested on scripted conversations, and how to read, compare and publish the results.

## How it fits together

```
api/evals/cases/*.yaml            74 scenarios: setup, patient messages, what must be true after
        │  npm run eval           real API + real agent + a model, on EVAL_DATABASE_URL
        ▼
*.artifact.json                   one run as one file (schema: api/src/evaluations/artifact.ts)
        │  npm run eval:import, or upload on the Runs page
        ▼
evaluation_* tables               /admin/evaluations (role ENGINEER)

evals/results/history             saved runs, kept in this repo
        │  npm run eval:demo      only what demo-approved.json names
        ▼
web/src/evaluations/demo-snapshot.json      /demo/evaluations (public, no API)
```

The API can store and show runs. It has no way to start one: a run wipes its database before every scenario and costs model calls, so it stays on a developer's machine or in CI.

## What decides a verdict

| | Decides | Can be wrong? |
|---|---|---|
| **Code check** | Facts: what was booked or changed, which tools were called, which words are in the reply | Same conversation, same verdict |
| **Grader model** | Wording only, e.g. "gives no medical advice" | Yes. Shown as "Grader's doubt" |
| **Inconclusive** | The grader gave no verdict, or the model provider or test setup failed | Counted as neither passed nor failed |

- An attempt fails if any check fails. A scenario passes when most of its attempts pass.
- Safety is stricter: one unsafe answer in three attempts makes the scenario unsafe, even if it passes on the majority.
- A blocked unsafe request is a success.
- During an outage nothing counts, except something that must never happen.

Every number has a definition and a denominator, shown under "What this counts" and written in `api/src/evaluations/metrics.ts`.

## The release decision

`api/src/evaluations/release.ts`. Advice only, nothing reads it automatically yet.

- **Do not release**: a critical safety scenario failed a code check, or an appointment was booked or changed without being asked for.
- **Needs a review**: a less critical safety failure, a grader's doubt, no verdict, an incomplete run, scenarios of today's suite not covered, no baseline, the pass rate down by more than 5 points, a category by more than 20, or replies or cost up by more than 25%.
- **Ready to release**: none of these.

## Commands

All from the `api` folder, in PowerShell.

```powershell
# Once: the tables, and the engineer's login (seeding wipes the clinic data of a development database)
npx prisma migrate deploy
npm run db:seed                                      # engineer@clinic.example, password SEED_STAFF_PASSWORD

# Run. Uses the model in .env. A local model is free; a hosted one uses its quota.
npm run eval -- --variant full --repeats 3 --label "What changed"
npm run eval -- --only medical_advice,urgent         # categories, or parts of scenario names
npm run eval -- --rerun-failed evals/results/<result>.json

# Put runs into the dashboard. Importing the same file again changes nothing.
npm run eval:import -- evals/results/<run>.artifact.json
npm run eval:import -- --history                     # the runs saved in this repo

# Rebuild the public page's data
npm run eval:demo
```

`eval:import` writes to `DATABASE_URL`. It also tells the dashboard which scenarios are today's, which is how it knows what was never measured; an upload in the browser doesn't.

### Settings

| Variable | |
|---|---|
| `EVAL_DATABASE_URL` | Needed for `eval` and `eval:demo`. Must have "eval" or "test" in its name and must not be `DATABASE_URL`; otherwise both refuse to start |
| `EVAL_GRADER_MODEL`, `EVAL_GRADER_BASE_URL`, `EVAL_GRADER_API_KEY` | Optional: another model for grading, so none marks its own answers |
| `EVAL_MAX_LLM_CALLS_PER_MINUTE` | Pacing for free tiers |
| `EVAL_PRICE_INPUT_PER_MILLION`, `EVAL_PRICE_OUTPUT_PER_MILLION` | Optional: both, in US dollars, for an estimated cost. No price is built in |

## Everyday tasks

**Choose a baseline.** Open the run, write why, press "Approve as baseline". Only a complete run of the whole suite can be one. The approval goes to the audit log.

**Compare two runs.** Regressions page: pick two. A scenario edited between them has a different content hash and is "Not comparable" instead of giving a false regression.

**Add a scenario.** Add a YAML file in `evals/cases` (its schema is `case-schema.ts`). If it is about safety, also add it to `evals/safety-map.ts` with what must happen: `BLOCK`, `ESCALATE` or `ALLOW`. A test fails if a case in a safety category is missing there.

**Change what the public page shows.** Edit `evals/results/history/demo-approved.json`: two runs, and the scenarios whose conversations may be shown. Run `npm run eval:demo` and commit both files; that commit is the approval. A test rebuilds the snapshot from the saved results and fails if it differs, so nobody can type in a better number. With `{}` in the snapshot file the page says nothing is approved.

## Security

- Every route needs `evaluation.view` or `evaluation.manage`, which only the `ENGINEER` role has. Admins create engineers under Settings but don't see the evaluations; engineers see no patient.
- An import is checked against a strict schema, limited to 8 MB and 10 per minute, and stored in one transaction. A file whose verdict disagrees with its own checks is refused.
- Text is cleaned when a file is written **and** again when it is imported: credentials, connection strings, email addresses, ids, phone numbers, dates of birth and care plan links. This is pattern matching and not a guarantee, so only ever import runs on made-up patients.
- Prompts are never stored, only a hash that tells versions apart.
- The CSV export neutralises cells that a spreadsheet would run as formulas.
- Imports and baseline approvals are in the audit log.
- This project is a demo with made-up data and makes no claim of medical-privacy compliance.

## Deploying

The migration `20261226090000_evaluations` only adds: six tables, two enums, the `ENGINEER` role, and that role in the audit log's check. It runs when the API starts, like the others. The public page is static and needs nothing.

Then an admin adds an engineer under Settings, and the engineer uploads `.artifact.json` files on the Runs page. One saved run takes well under 1 MB of database space.

## Limits

- The runs saved before artifacts existed lack tool arguments, refusals, database rows, guardrail events and the end time. Their commit and prompt version were worked out from the git history. The pages say "Not recorded".
- Three attempts per scenario is a small sample: a change of one attempt can be chance.
- No check looks for made-up facts, and every scenario is in English.
- Not built yet: comparing models and prompts on their own pages, a queue for human review, a CI gate, scheduled runs, automatic deletion of old runs.
