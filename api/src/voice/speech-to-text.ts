/**
 * Speech to text. The voice endpoint only knows this interface; which implementation is
 * used is decided by .env (see speechToTextFromEnv). An abstract class rather than a
 * TypeScript interface because Nest needs a runtime value to inject by, like EmailSender.
 *
 * Privacy: audio arrives as a Buffer in memory and is passed straight on. Nothing here
 * writes it anywhere or logs the transcript.
 */

export interface AudioInput {
  /** The recording, in memory only. */
  data: Buffer;
  /** As validated by the endpoint, e.g. "audio/webm". */
  mimeType: string;
  /** The provider uses the extension to recognise the format, e.g. "recording.webm". */
  filename: string;
}

export abstract class SpeechToTextProvider {
  abstract transcribe(audio: AudioInput): Promise<{ text: string }>;
}

/**
 * What can go wrong, without the provider's own words: BUSY (its rate limit) or FAILED
 * (anything else). The endpoint turns these into messages for the patient, so a raw
 * provider error or the key can never reach the client.
 */
export class SpeechToTextError extends Error {
  constructor(
    readonly kind: 'BUSY' | 'FAILED',
    /** Safe to log: a status code or a short reason, never the response body. */
    readonly detail: string,
  ) {
    super(`Speech to text ${kind}: ${detail}`);
  }
}

export interface GroqWhisperConfig {
  apiKey: string;
  model: string;
  /** ISO-639-1, e.g. "en". Telling Whisper the language makes it faster and more accurate. */
  language: string;
  timeoutMs: number;
}

const GROQ_TRANSCRIPTIONS_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

/** Groq's hosted Whisper, through its OpenAI-compatible transcription endpoint. */
export class GroqWhisperProvider extends SpeechToTextProvider {
  constructor(
    private readonly config: GroqWhisperConfig,
    // A test seam: tests pass a fake fetch, so no real call is made.
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    super();
  }

  async transcribe(audio: AudioInput): Promise<{ text: string }> {
    // multipart/form-data: one request carrying several named parts, one of them a file.
    // fetch writes the boundary and Content-Type header itself, so we don't set them.
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio.data)], { type: audio.mimeType }), audio.filename);
    form.append('model', this.config.model);
    form.append('language', this.config.language);
    form.append('response_format', 'json');

    let res: Response;
    try {
      res = await this.fetchFn(GROQ_TRANSCRIPTIONS_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
      throw new SpeechToTextError('FAILED', timedOut ? 'timeout' : 'network');
    }

    if (res.status === 429) throw new SpeechToTextError('BUSY', 'status 429');
    if (!res.ok) throw new SpeechToTextError('FAILED', `status ${res.status}`);

    const body = (await res.json().catch(() => null)) as { text?: unknown } | null;
    if (typeof body?.text !== 'string') throw new SpeechToTextError('FAILED', 'unexpected response');
    return { text: body.text.trim() };
  }
}

/**
 * Reads the settings from .env. Throws if the key or model is missing, and the API calls
 * it at startup, so a misconfigured server refuses to start instead of failing later on
 * a patient's first recording.
 */
export function speechToTextFromEnv(env: NodeJS.ProcessEnv = process.env): SpeechToTextProvider {
  const missing = ['GROQ_API_KEY', 'STT_MODEL'].filter((name) => !env[name]);
  if (missing.length) {
    throw new Error(`Missing environment variable ${missing.join(' and ')} (voice input). Copy .env.example to .env and fill it in.`);
  }
  return new GroqWhisperProvider({
    apiKey: env.GROQ_API_KEY!,
    model: env.STT_MODEL!,
    language: env.STT_LANGUAGE || 'en',
    timeoutMs: Number(env.STT_TIMEOUT_MS || 20_000),
  });
}
