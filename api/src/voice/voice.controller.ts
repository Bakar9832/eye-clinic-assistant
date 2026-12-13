import {
  ArgumentsHost,
  Catch,
  Controller,
  ExceptionFilter,
  HttpCode,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  PayloadTooLargeException,
  Post,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ThrottlerException, ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { CurrentPatient, SessionGuard, type PatientActor } from '../auth/session.guard.js';
import { httpError } from '../http/http-error.js';
import { ALLOWED_MIME_TYPES, audioDurationSeconds, baseMimeType, MIME_TYPE_OF, sniffAudioFormat } from './audio-format.js';
import { SpeechToTextError, SpeechToTextProvider } from './speech-to-text.js';
import { Requires } from '../auth/permissions.js';

/** Groq's limit for a direct upload. A 60-second browser recording is well under 1 MB. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
/** The browser stops at 60 s; a little slack for files that state a length. */
export const MAX_AUDIO_SECONDS = 65;
/** Per patient. Kept in memory, so it starts again when the server restarts. */
export const VOICE_LIMIT = { requests: 5, perMs: 60_000 };
/** The page sets this; a cross-site form can't (see JsonOnlyMiddleware). */
export const VOICE_UPLOAD_HEADER = 'x-voice-upload';

export const VOICE_MESSAGES = {
  busy: 'Voice is busy right now, please type your message instead.',
  failed: "Sorry, voice didn't work this time. Please try again or type your message.",
  tooLarge: 'That recording is too large. Please keep it under a minute.',
  tooLong: 'That recording is too long. Please keep it under a minute.',
  wrongType: 'That file type is not supported. Please record again.',
  missing: 'No recording was received. Please try again.',
  rateLimited: "You've used voice a lot in the last minute. Please wait a moment or type your message.",
};

/**
 * Counts per logged-in patient, not per IP address: SessionGuard runs first and puts the
 * patient on the request. Our usual error shape instead of the library's.
 */
@Injectable()
export class PatientThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    return `patient:${String(req.patientId)}`;
  }

  protected override async throwThrottlingException(): Promise<void> {
    throw httpError(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', VOICE_MESSAGES.rateLimited);
  }
}

/** Multer's "file too large" (and a stray ThrottlerException), in our usual error shape. */
@Catch(PayloadTooLargeException, ThrottlerException)
class VoiceUploadFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const error =
      exception instanceof PayloadTooLargeException
        ? httpError(HttpStatus.PAYLOAD_TOO_LARGE, 'AUDIO_TOO_LARGE', VOICE_MESSAGES.tooLarge)
        : httpError(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', VOICE_MESSAGES.rateLimited);
    res.status(error.getStatus()).json(error.getResponse());
  }
}

/**
 * Voice input: audio in, text out. The text goes back to the browser, which puts it in the
 * message box for the patient to check; sending it is a normal POST /chat. So the agent,
 * the guardrails and the booking rules see exactly what they'd see for typed text.
 *
 * Privacy: the audio lives in memory for the length of this request only (multer's
 * memoryStorage, never a temp file) and is not saved, logged or put in the database.
 * The log line has the length and the outcome, never the transcript.
 */
@Controller('voice')
export class VoiceController {
  private readonly logger = new Logger('Voice');

  constructor(private readonly speech: SpeechToTextProvider) {}

  @Post('transcribe')
  @HttpCode(HttpStatus.OK)
  // Guards run before interceptors: a visitor who isn't logged in, or is over the limit,
  // is refused before the upload is read.
  @UseGuards(SessionGuard, PatientThrottlerGuard)
  @Requires('voice.transcribe')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_AUDIO_BYTES, files: 1, fields: 0 } }))
  @UseFilters(VoiceUploadFilter)
  async transcribe(@UploadedFile() file: Express.Multer.File | undefined, @CurrentPatient() _me: PatientActor) {
    const started = Date.now();
    if (!file?.buffer?.length) throw httpError(HttpStatus.BAD_REQUEST, 'AUDIO_MISSING', VOICE_MESSAGES.missing);

    // The label the browser chose, then the bytes themselves.
    const format = sniffAudioFormat(file.buffer);
    if (!ALLOWED_MIME_TYPES.has(baseMimeType(file.mimetype)) || !format) {
      this.logger.log(`Refused: unsupported type`);
      throw httpError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'AUDIO_TYPE', VOICE_MESSAGES.wrongType);
    }

    const seconds = await audioDurationSeconds(file.buffer, format);
    const length = seconds === null ? 'length unknown' : `${seconds.toFixed(1)} s`;
    if (seconds !== null && seconds > MAX_AUDIO_SECONDS) {
      this.logger.log(`Refused: too long (${length})`);
      throw httpError(HttpStatus.PAYLOAD_TOO_LARGE, 'AUDIO_TOO_LONG', VOICE_MESSAGES.tooLong);
    }

    try {
      const { text } = await this.speech.transcribe({ data: file.buffer, mimeType: MIME_TYPE_OF[format], filename: `recording.${format === 'mp4' ? 'm4a' : format}` });
      this.logger.log(`Transcribed: ${length}, ${Date.now() - started} ms, ok`);
      return { text };
    } catch (error) {
      const busy = error instanceof SpeechToTextError && error.kind === 'BUSY';
      const detail = error instanceof SpeechToTextError ? error.detail : 'unexpected error';
      this.logger.warn(`Transcription failed: ${length}, ${Date.now() - started} ms, ${detail}`);
      throw busy
        ? httpError(HttpStatus.SERVICE_UNAVAILABLE, 'VOICE_BUSY', VOICE_MESSAGES.busy)
        : httpError(HttpStatus.BAD_GATEWAY, 'VOICE_FAILED', VOICE_MESSAGES.failed);
    }
  }
}
