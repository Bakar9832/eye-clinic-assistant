// Voice input: POST /voice/transcribe with a fake speech-to-text provider (no network).
// Checks the doors (login, CSRF header, rate limit), the checks on the file (size, type,
// length) and that provider errors reach the patient as plain messages only.

import { Logger } from '@nestjs/common';
import type request from 'supertest';
import { SpeechToTextError } from '../src/voice/speech-to-text.js';
import { MAX_AUDIO_BYTES, VOICE_MESSAGES } from '../src/voice/voice.controller.js';
import { createTestApp, login, type TestApp } from './harness.js';

let t: TestApp;
let n = 0;

beforeAll(async () => {
  t = await createTestApp();
});
beforeEach(async () => {
  await t.reset();
});
afterAll(async () => {
  await t.app.close();
});

/** A fresh patient per test, so the per-patient rate limit never carries over. */
const patient = () => login(t, `voice.patient${++n}@example.com`);

/** Starts like a WebM file (the EBML signature), which is all the type check reads. */
const webm = (size = 2048) => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(size - 4, 1)]);

/** A real WAV file of silence: 8 kHz, 8-bit, mono. Its header states its length. */
function wav(seconds: number): Buffer {
  const data = Math.round(seconds * 8000);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(8000, 24); // sample rate
  header.writeUInt32LE(8000, 28); // bytes per second
  header.writeUInt16LE(1, 32); // block align
  header.writeUInt16LE(8, 34); // bits per sample
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data, 40);
  return Buffer.concat([header, Buffer.alloc(data, 128)]);
}

type Client = ReturnType<typeof request> | ReturnType<typeof request.agent>;
function upload(client: Client, file: Buffer, opts: { contentType?: string; filename?: string; header?: boolean } = {}) {
  const req = client.post('/voice/transcribe');
  if (opts.header !== false) req.set('X-Voice-Upload', '1');
  return req.attach('file', file, { filename: opts.filename ?? 'recording.webm', contentType: opts.contentType ?? 'audio/webm' });
}

const reason = (res: { body: { reasons?: { message: string }[] } }) => res.body.reasons?.[0]?.message;

describe('POST /voice/transcribe', () => {
  it('V1. returns the transcript and passes the audio on as it came', async () => {
    const browser = await patient();
    const audio = webm();
    const res = await upload(browser, audio, { contentType: 'audio/webm;codecs=opus' }).expect(200);

    expect(res.body).toEqual({ text: 'Book me an eye test on Friday.' });
    expect(t.speech.calls).toHaveLength(1);
    expect(t.speech.calls[0]).toMatchObject({ mimeType: 'audio/webm', filename: 'recording.webm' });
    expect(Buffer.compare(t.speech.calls[0].data, audio)).toBe(0);
  });

  it('V2. refuses a visitor who is not logged in, before reading the file', async () => {
    const res = await upload(t.http(), webm()).expect(401);
    expect(res.body.error).toBe('UNAUTHENTICATED');
    expect(t.speech.calls).toHaveLength(0);
  });

  it('V3. refuses a file over 25 MB', async () => {
    const browser = await patient();
    const res = await upload(browser, webm(MAX_AUDIO_BYTES + 1)).expect(413);
    expect(res.body.error).toBe('AUDIO_TOO_LARGE');
    expect(reason(res)).toBe(VOICE_MESSAGES.tooLarge);
    expect(t.speech.calls).toHaveLength(0);
  });

  it('V4. refuses a type that is not audio', async () => {
    const browser = await patient();
    const res = await upload(browser, Buffer.from('just some text, not audio'), { contentType: 'text/plain', filename: 'notes.txt' }).expect(415);
    expect(res.body.error).toBe('AUDIO_TYPE');
    expect(t.speech.calls).toHaveLength(0);
  });

  it('V5. refuses a file labelled as audio whose bytes are not audio', async () => {
    const browser = await patient();
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
    const res = await upload(browser, png, { contentType: 'audio/webm' }).expect(415);
    expect(res.body.error).toBe('AUDIO_TYPE');
    expect(t.speech.calls).toHaveLength(0);
  });

  it('V6. refuses a recording that says it is longer than a minute; a short one is fine', async () => {
    const browser = await patient();
    const long = await upload(browser, wav(70), { contentType: 'audio/wav', filename: 'long.wav' }).expect(413);
    expect(long.body.error).toBe('AUDIO_TOO_LONG');
    expect(t.speech.calls).toHaveLength(0);

    await upload(browser, wav(3), { contentType: 'audio/wav', filename: 'short.wav' }).expect(200);
    expect(t.speech.calls[0]).toMatchObject({ mimeType: 'audio/wav', filename: 'recording.wav' });
  });

  it("V7. the provider's 429 becomes \"Voice is busy\", nothing more", async () => {
    t.speech.respond = async () => {
      throw new SpeechToTextError('BUSY', 'status 429');
    };
    const browser = await patient();
    const res = await upload(browser, webm()).expect(503);
    expect(res.body).toEqual({ error: 'VOICE_BUSY', reasons: [{ code: 'VOICE_BUSY', message: VOICE_MESSAGES.busy }] });
  });

  it('V8. any other provider failure is a generic message, never the raw error', async () => {
    t.speech.respond = async () => {
      throw new Error('raw provider error with gsk_secret_key_123');
    };
    const browser = await patient();
    const res = await upload(browser, webm()).expect(502);
    expect(res.body.error).toBe('VOICE_FAILED');
    expect(reason(res)).toBe(VOICE_MESSAGES.failed);
    expect(JSON.stringify(res.body)).not.toMatch(/raw|gsk_/);
  });

  it('V9. without the X-Voice-Upload header a multipart post is refused (CSRF)', async () => {
    const browser = await patient();
    const res = await upload(browser, webm(), { header: false }).expect(415);
    expect(res.body.error).toBe('JSON_REQUIRED');
    expect(t.speech.calls).toHaveLength(0);
  });

  it('V10. a multipart post to any other route is still refused, header or not', async () => {
    const browser = await patient();
    const res = await browser.post('/chat').set('X-Voice-Upload', '1').attach('file', webm(), 'recording.webm').expect(415);
    expect(res.body.error).toBe('JSON_REQUIRED');
  });

  it('V11. no file in the upload is a plain 400', async () => {
    const browser = await patient();
    await browser.post('/voice/transcribe').set('X-Voice-Upload', '1').field('note', 'no file here').expect(400);
    expect(t.speech.calls).toHaveLength(0);
  });

  it('V12. three a minute per patient; the fourth is refused, another patient is unaffected', async () => {
    const first = await patient();
    for (let i = 0; i < 3; i++) await upload(first, webm()).expect(200);
    const fourth = await upload(first, webm()).expect(429);
    expect(fourth.body.error).toBe('RATE_LIMITED');
    expect(t.speech.calls).toHaveLength(3);

    const second = await patient();
    await upload(second, webm()).expect(200);
  });

  it('V13. the log never contains the transcript', async () => {
    const secretWords = 'my private sentence about my eyes';
    t.speech.respond = async () => ({ text: secretWords });
    const lines: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '));
      }),
    );
    try {
      const browser = await patient();
      await upload(browser, webm()).expect(200);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(lines.some((l) => l.includes('Transcribed'))).toBe(true);
    expect(lines.join('\n')).not.toContain(secretWords);
  });
});
