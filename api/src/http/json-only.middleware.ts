import { HttpStatus, Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

const CHANGES_STATE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** The routes that take a file, and the header that must come with it. */
export const UPLOAD_ROUTES: Record<string, string> = {
  '/voice/transcribe': 'x-voice-upload',
  '/staff/evaluations/imports': 'x-artifact-upload',
};

/**
 * CSRF protection. A malicious site can make a browser submit an HTML form to us with
 * the session cookie attached, but a form can't send Content-Type: application/json,
 * and a cross-site fetch() that tries is blocked by the browser unless we allow it
 * (we don't). So every request that changes something must be JSON.
 *
 * The exception: a file upload has to be multipart/form-data, which a form CAN send.
 * So those routes also need a custom header (e.g. x-voice-upload: 1). A form can't add headers,
 * and a cross-site fetch() that adds one needs the browser to ask us first (a CORS
 * preflight), which we refuse. Same protection, different signal.
 */
@Injectable()
export class JsonOnlyMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    if (!CHANGES_STATE.has(req.method)) return next();
    const contentType = req.headers['content-type'] ?? '';
    if (contentType.startsWith('application/json')) return next();

    const uploadHeader = UPLOAD_ROUTES[req.originalUrl.split('?')[0]];
    if (uploadHeader && contentType.startsWith('multipart/form-data') && req.headers[uploadHeader] === '1') return next();

    res.status(HttpStatus.UNSUPPORTED_MEDIA_TYPE).json({
      error: 'JSON_REQUIRED',
      reasons: [{ code: 'JSON_REQUIRED', message: 'Send this request as application/json.' }],
    });
  }
}
