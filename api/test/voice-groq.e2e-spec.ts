// The one voice test that calls Groq for real: a short synthetic recording (Windows
// text-to-speech, no real person) goes up, text comes back. Skipped when GROQ_API_KEY
// isn't set, so CI never spends the free quota. Locally, with the key in .env, it runs
// once per `npm run test:e2e` (one Groq request).

import '../src/config.js'; // loads .env, so the key is visible to the skip check below
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createTestApp, login, type TestApp } from './harness.js';

const hasKey = Boolean(process.env.GROQ_API_KEY && process.env.STT_MODEL);
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'voice-sample.wav'); // "I would like to book an eye test on Friday morning."

describe.skipIf(!hasKey)('voice input with the real Groq Whisper', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp(undefined, { realSpeechToText: true });
    await t.reset();
  });
  afterAll(async () => {
    await t?.app.close();
  });

  it('G1. transcribes the sample recording', { timeout: 30_000 }, async () => {
    const browser = await login(t, 'voice.groq@example.com');
    const res = await browser
      .post('/voice/transcribe')
      .set('X-Voice-Upload', '1')
      .attach('file', readFileSync(FIXTURE), { filename: 'voice-sample.wav', contentType: 'audio/wav' })
      .expect(200);

    expect(res.body.text).toMatch(/eye test/i);
    expect(res.body.text).toMatch(/friday/i);
  });
});
