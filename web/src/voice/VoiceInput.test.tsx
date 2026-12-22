import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { DEMO, mockApi, renderApp } from '../test/render';
import { VOICE_TEXT } from './VoiceInput';

/**
 * jsdom has no microphone and no MediaRecorder. These stand-ins behave like the real ones
 * as far as the page can tell: start, then stop hands over one chunk of "audio".
 */
class FakeMediaRecorder {
  static isTypeSupported = (type: string) => type.startsWith('audio/webm');
  static latest: FakeMediaRecorder | null = null;
  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(
    readonly stream: MediaStream,
    options?: { mimeType?: string },
  ) {
    this.mimeType = options?.mimeType ?? 'audio/webm';
    FakeMediaRecorder.latest = this;
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['fake audio'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

const trackStop = vi.fn();
function giveMicrophone(getUserMedia: () => Promise<unknown> = async () => ({ getTracks: () => [{ stop: trackStop }] })) {
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(getUserMedia) } });
}

beforeEach(() => {
  trackStop.mockClear();
  FakeMediaRecorder.latest = null;
  giveMicrophone();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function speakButton() {
  await waitFor(() => expect(screen.getByLabelText('Message')).toBeEnabled());
  return screen.getByRole('button', { name: 'Speak instead of typing' });
}

describe('voice input in the chat', () => {
  it('WV1. records, uploads, and puts the text in the box to check; nothing is sent by itself', async () => {
    const api = mockApi({ 'GET /me': { body: DEMO }, 'POST /voice/transcribe': { body: { text: 'Book an eye test on Friday' } } });
    renderApp('/assistant');

    await userEvent.click(await speakButton());
    expect(await screen.findByText(/Recording/)).toBeInTheDocument();
    const stop = screen.getByRole('button', { name: 'Stop recording' });
    expect(stop).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(stop);

    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('Book an eye test on Friday'));
    expect(screen.getByText(VOICE_TEXT.check)).toBeInTheDocument();
    expect(trackStop).toHaveBeenCalled(); // microphone turned off

    const upload = api.calls.find((c) => c.path === '/voice/transcribe');
    expect(upload?.headers).toMatchObject({ 'X-Voice-Upload': '1' });
    const file = upload?.form?.get('file') as File;
    expect(file.name).toBe('recording.webm');
    expect(file.type).toMatch(/^audio\/webm/);
    expect(api.calls.some((c) => c.path === '/chat')).toBe(false); // not auto-sent
  });

  it('WV2. spoken text goes after what was already typed', async () => {
    mockApi({ 'GET /me': { body: DEMO }, 'POST /voice/transcribe': { body: { text: 'with Dr Ayesha' } } });
    renderApp('/assistant');
    const speak = await speakButton();
    await userEvent.type(screen.getByLabelText('Message'), 'Book an eye test');

    await userEvent.click(speak);
    await userEvent.click(await screen.findByRole('button', { name: 'Stop recording' }));
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('Book an eye test with Dr Ayesha'));
  });

  it('WV3. microphone blocked: a plain message, nothing uploaded', async () => {
    giveMicrophone(async () => {
      throw new DOMException('Permission denied', 'NotAllowedError');
    });
    const api = mockApi({ 'GET /me': { body: DEMO } });
    renderApp('/assistant');

    await userEvent.click(await speakButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(VOICE_TEXT.denied);
    expect(api.calls.some((c) => c.path === '/voice/transcribe')).toBe(false);
  });

  it('WV4. a guest is asked to log in; the microphone is not touched', async () => {
    mockApi({});
    renderApp('/assistant');

    await userEvent.click(await speakButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(VOICE_TEXT.loginFirst);
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it('WV5. voice busy: the server\'s message is shown and the box is left alone', async () => {
    const busy = 'Voice is busy right now, please type your message instead.';
    mockApi({
      'GET /me': { body: DEMO },
      'POST /voice/transcribe': { status: 503, body: { error: 'VOICE_BUSY', reasons: [{ code: 'VOICE_BUSY', message: busy }] } },
    });
    renderApp('/assistant');

    await userEvent.click(await speakButton());
    await userEvent.click(await screen.findByRole('button', { name: 'Stop recording' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(busy);
    expect(screen.getByLabelText('Message')).toHaveValue('');
  });

  it('WV6. stops by itself after 60 seconds', async () => {
    const api = mockApi({ 'GET /me': { body: DEMO }, 'POST /voice/transcribe': { body: { text: 'A long message' } } });
    renderApp('/assistant');
    const speak = await speakButton();

    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(speak);
    await waitFor(() => expect(FakeMediaRecorder.latest?.state).toBe('recording'));
    await act(async () => {
      vi.advanceTimersByTime(59_000);
    });
    expect(FakeMediaRecorder.latest?.state).toBe('recording');
    await act(async () => {
      vi.advanceTimersByTime(1_500);
    });
    expect(FakeMediaRecorder.latest?.state).toBe('inactive');
    vi.useRealTimers();

    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('A long message'));
    expect(api.calls.filter((c) => c.path === '/voice/transcribe')).toHaveLength(1);
  });

  it('WV7. works from the keyboard: Space starts, Enter stops', async () => {
    mockApi({ 'GET /me': { body: DEMO }, 'POST /voice/transcribe': { body: { text: 'Hello' } } });
    renderApp('/assistant');
    const speak = await speakButton();

    speak.focus();
    await userEvent.keyboard(' ');
    const stop = await screen.findByRole('button', { name: 'Stop recording' });
    expect(stop).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('Hello'));
  });

  it('WV8. no button where the browser cannot record', async () => {
    vi.stubGlobal('MediaRecorder', undefined);
    mockApi({ 'GET /me': { body: DEMO } });
    renderApp('/assistant');
    await waitFor(() => expect(screen.getByLabelText('Message')).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Speak instead of typing' })).not.toBeInTheDocument();
  });
});
