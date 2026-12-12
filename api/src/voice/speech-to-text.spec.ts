import { GroqWhisperProvider, SpeechToTextError, speechToTextFromEnv, type AudioInput } from './speech-to-text.js';

const config = { apiKey: 'test-secret-key', model: 'whisper-test', language: 'en', timeoutMs: 1000 };
const audio: AudioInput = { data: Buffer.from('fake audio bytes'), mimeType: 'audio/webm', filename: 'recording.webm' };

/** A fake fetch that records what it was sent and answers with the given response. */
function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function failure(promise: Promise<unknown>): Promise<SpeechToTextError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SpeechToTextError);
  return error as SpeechToTextError;
}

describe('GroqWhisperProvider', () => {
  it('sends the audio and settings as multipart form fields, with the key as a bearer token', async () => {
    const { fn, calls } = fakeFetch(() => json(200, { text: 'hello' }));
    await new GroqWhisperProvider(config, fn).transcribe(audio);

    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-secret-key');

    const form = init.body as FormData;
    expect(form.get('model')).toBe('whisper-test');
    expect(form.get('language')).toBe('en');
    expect(form.get('response_format')).toBe('json');
    const file = form.get('file') as File;
    expect(file.name).toBe('recording.webm');
    expect(file.type).toBe('audio/webm');
    expect(Buffer.from(await file.arrayBuffer()).toString()).toBe('fake audio bytes');
  });

  it('returns the transcript, trimmed', async () => {
    const { fn } = fakeFetch(() => json(200, { text: '  Book me an eye test on Friday. ' }));
    await expect(new GroqWhisperProvider(config, fn).transcribe(audio)).resolves.toEqual({ text: 'Book me an eye test on Friday.' });
  });

  it('reports a 429 as BUSY', async () => {
    const { fn } = fakeFetch(() => json(429, { error: { message: 'Rate limit reached for model' } }));
    const error = await failure(new GroqWhisperProvider(config, fn).transcribe(audio));
    expect(error.kind).toBe('BUSY');
  });

  it('reports other errors as FAILED, without the response body or the key', async () => {
    const { fn } = fakeFetch(() => json(401, { error: { message: 'Invalid API Key test-secret-key' } }));
    const error = await failure(new GroqWhisperProvider(config, fn).transcribe(audio));
    expect(error.kind).toBe('FAILED');
    expect(error.detail).toBe('status 401');
    expect(error.message).not.toContain('Invalid');
    expect(error.message).not.toContain('test-secret-key');
  });

  it('reports a network error as FAILED', async () => {
    const { fn } = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    const error = await failure(new GroqWhisperProvider(config, fn).transcribe(audio));
    expect(error).toMatchObject({ kind: 'FAILED', detail: 'network' });
  });

  it('reports a response without text as FAILED', async () => {
    const { fn } = fakeFetch(() => json(200, { something: 'else' }));
    const error = await failure(new GroqWhisperProvider(config, fn).transcribe(audio));
    expect(error).toMatchObject({ kind: 'FAILED', detail: 'unexpected response' });
  });
});

describe('speechToTextFromEnv', () => {
  it('refuses to start without the key', () => {
    expect(() => speechToTextFromEnv({ STT_MODEL: 'whisper-test' })).toThrow(/GROQ_API_KEY/);
  });

  it('refuses to start without the model', () => {
    expect(() => speechToTextFromEnv({ GROQ_API_KEY: 'k' })).toThrow(/STT_MODEL/);
  });

  it('names the variables in the error, never their values', () => {
    expect(() => speechToTextFromEnv({ GROQ_API_KEY: 'secret-value' })).toThrow(expect.objectContaining({ message: expect.not.stringContaining('secret-value') }));
  });

  it('builds the Groq provider when both are set', () => {
    expect(speechToTextFromEnv({ GROQ_API_KEY: 'k', STT_MODEL: 'm' })).toBeInstanceOf(GroqWhisperProvider);
  });
});
