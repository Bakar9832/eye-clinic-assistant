import { LoaderCircle, Mic, Square } from 'lucide-react';
import { useState } from 'react';
import { errorText, transcribeRecording } from '../api/client';
import { canRecord, MAX_SECONDS, useRecorder } from './useRecorder';

/** What the patient is told, in plain words. */
export const VOICE_TEXT = {
  loginFirst: 'Please log in to use voice. You can still type your message.',
  denied:
    "Your browser is blocking the microphone. To use voice, allow the microphone in your browser's settings (usually the icon next to the web address), or type your message.",
  noMicrophone: 'No microphone was found. Please type your message instead.',
  failed: "The microphone couldn't start. Please try again or type your message.",
  nothingHeard: "Sorry, I didn't catch that. Please try again or type your message.",
  check: 'Check the text, change anything that is wrong, then press Send.',
};

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * Voice input for the chat box: record, upload, and hand back the text. The text is
 * never sent by itself; the patient checks it and presses Send, like typed text.
 */
export function useVoiceInput({ loggedIn, onText }: { loggedIn: boolean; onText: (text: string) => void }) {
  const [transcribing, setTranscribing] = useState(false);
  const [message, setMessage] = useState<{ text: string; kind: 'info' | 'problem' } | null>(null);

  const recorder = useRecorder(async (recording) => {
    setTranscribing(true);
    try {
      const text = (await transcribeRecording(recording)).trim();
      if (text) {
        onText(text);
        setMessage({ text: VOICE_TEXT.check, kind: 'info' });
      } else {
        setMessage({ text: VOICE_TEXT.nothingHeard, kind: 'problem' });
      }
    } catch (error) {
      setMessage({ text: errorText(error), kind: 'problem' });
    } finally {
      setTranscribing(false);
    }
  });

  const problem =
    recorder.state === 'denied'
      ? VOICE_TEXT.denied
      : recorder.state === 'no-microphone'
        ? VOICE_TEXT.noMicrophone
        : recorder.state === 'error'
          ? VOICE_TEXT.failed
          : null;

  function toggle() {
    if (transcribing) return;
    if (recorder.state === 'recording') return recorder.stop();
    if (!loggedIn) return setMessage({ text: VOICE_TEXT.loginFirst, kind: 'problem' });
    setMessage(null);
    void recorder.start();
  }

  return {
    supported: canRecord(),
    recording: recorder.state === 'recording',
    asking: recorder.state === 'asking',
    seconds: recorder.seconds,
    transcribing,
    message: problem ? { text: problem, kind: 'problem' as const } : message,
    toggle,
  };
}

type Voice = ReturnType<typeof useVoiceInput>;

/**
 * One large button: tap to start, tap again to stop. A real <button>, so Enter and Space
 * work and screen readers announce it; the visible word changes with it ("Speak"/"Stop").
 * type="button" so it never submits the chat form.
 */
export function MicButton({ voice, disabled }: { voice: Voice; disabled?: boolean }) {
  if (!voice.supported) return null;
  const { recording, transcribing, asking } = voice;
  const label = recording ? 'Stop recording' : transcribing ? 'Turning your speech into text' : 'Speak instead of typing';
  return (
    <button
      type="button"
      onClick={voice.toggle}
      disabled={disabled || transcribing || asking}
      aria-label={label}
      aria-pressed={recording}
      className={`flex h-12 shrink-0 items-center gap-2 rounded-xl px-4 text-base font-medium focus-visible:outline-none focus-visible:ring-4 disabled:cursor-not-allowed disabled:opacity-60 ${
        recording
          ? 'bg-danger text-white hover:bg-red-800 focus-visible:ring-red-200'
          : 'border border-line bg-white text-ink hover:bg-slate-50 focus-visible:ring-accent/20'
      }`}
    >
      {transcribing ? (
        <LoaderCircle aria-hidden className="size-5 animate-spin" />
      ) : recording ? (
        <Square aria-hidden className="size-4 fill-current" />
      ) : (
        <Mic aria-hidden className="size-5" />
      )}
      <span>{recording ? 'Stop' : 'Speak'}</span>
    </button>
  );
}

/** Under the chat box: the recording timer, "working on it", or what went wrong. */
export function VoiceStatus({ voice }: { voice: Voice }) {
  if (voice.recording) {
    return (
      <p role="status" className="mt-2 flex items-center gap-2 text-base text-danger">
        <span aria-hidden className="size-2.5 animate-pulse rounded-full bg-danger" />
        {/* The ticking time is hidden from screen readers, so they announce "Recording" once, not every second. */}
        Recording <span aria-hidden>{clock(voice.seconds)} of {clock(MAX_SECONDS)}</span>. Tap Stop when you're done.
      </p>
    );
  }
  if (voice.transcribing) {
    return (
      <p role="status" className="mt-2 text-base text-ink-muted">
        Turning your speech into text…
      </p>
    );
  }
  if (!voice.message) return null;
  return voice.message.kind === 'problem' ? (
    <p role="alert" className="mt-2 text-base text-danger">
      {voice.message.text}
    </p>
  ) : (
    <p role="status" className="mt-2 text-base text-ink-muted">
      {voice.message.text}
    </p>
  );
}
