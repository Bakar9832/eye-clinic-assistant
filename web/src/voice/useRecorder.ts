import { useCallback, useEffect, useRef, useState } from 'react';

/** The longest recording; it stops by itself here. The API refuses longer files too. */
export const MAX_SECONDS = 60;

export type RecorderState =
  | 'idle'
  | 'asking' // waiting for the patient to answer the browser's microphone prompt
  | 'recording'
  | 'denied' // the patient (or the browser's settings) said no to the microphone
  | 'no-microphone'
  | 'error';

/**
 * The formats to try, best first. Chrome, Edge and Firefox record WebM (Opus); Safari
 * can't, and records MP4 instead. The API accepts both.
 */
const PREFERRED_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

/** True when this browser can record at all (needs a secure page: https or localhost). */
export function canRecord(): boolean {
  return typeof window !== 'undefined' && typeof window.MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
}

function pickMimeType(): string | undefined {
  return PREFERRED_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
}

/**
 * Records from the microphone with the browser's MediaRecorder.
 *
 * How it works: getUserMedia asks for the microphone (the browser shows its permission
 * prompt) and gives a live audio stream. MediaRecorder compresses that stream as it goes
 * and hands us chunks; on stop we join them into one Blob, the file we upload. Stopping
 * the stream's tracks turns the microphone (and the browser's red dot) off.
 *
 * `onDone` gets the finished recording. Nothing is kept after that: the Blob lives only
 * until it has been uploaded.
 */
export function useRecorder(onDone: (recording: Blob) => void) {
  const [state, setState] = useState<RecorderState>('idle');
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  // Always the latest callback, without restarting anything when it changes.
  const done = useRef(onDone);
  done.current = onDone;

  const stopTimer = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };

  const stop = useCallback(() => {
    stopTimer();
    if (recorder.current?.state === 'recording') recorder.current.stop(); // onstop does the rest
  }, []);

  const start = useCallback(async () => {
    if (recorder.current?.state === 'recording') return;
    setState('asking');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      const name = error instanceof DOMException ? error.name : '';
      setState(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' ? 'no-microphone' : 'error');
      return;
    }

    const mimeType = pickMimeType();
    const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = () => {
      stream.getTracks().forEach((track) => track.stop()); // microphone off
      recorder.current = null;
      setState('idle');
      const recording = new Blob(chunks, { type: rec.mimeType || mimeType || 'audio/webm' });
      if (recording.size > 0) done.current(recording);
    };
    recorder.current = rec;
    rec.start();

    const startedAt = Date.now();
    setSeconds(0);
    setState('recording');
    timer.current = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      setSeconds(Math.min(elapsed, MAX_SECONDS));
      if (elapsed >= MAX_SECONDS) stop(); // the automatic stop at one minute
    }, 250);
  }, [stop]);

  // Leaving the page mid-recording: stop and throw the recording away.
  useEffect(
    () => () => {
      stopTimer();
      const rec = recorder.current;
      if (rec && rec.state === 'recording') {
        rec.onstop = () => rec.stream.getTracks().forEach((track) => track.stop());
        rec.stop();
      }
    },
    [],
  );

  return { state, seconds, start, stop };
}
