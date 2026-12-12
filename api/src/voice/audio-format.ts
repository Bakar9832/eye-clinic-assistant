/**
 * What kind of audio an upload really is, from its first bytes ("magic numbers"), and how
 * long it is when the file says so. The browser's Content-Type is only a label it chose;
 * the bytes are what the file is.
 */
import { parseBuffer } from 'music-metadata';

export type AudioFormat = 'webm' | 'ogg' | 'flac' | 'wav' | 'mp3' | 'mp4';

/** The types the endpoint accepts as labels (lowercase, without ";codecs=..."). */
export const ALLOWED_MIME_TYPES = new Set([
  'audio/webm',
  'video/webm', // some browsers label an audio-only webm recording as video
  'audio/ogg',
  'audio/flac',
  'audio/x-flac',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'video/mp4', // Safari records into an mp4 container
]);

/** What each format is called when passed on, e.g. recording.m4a. */
export const MIME_TYPE_OF: Record<AudioFormat, string> = {
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  mp4: 'audio/mp4',
};

const ascii = (data: Buffer, start: number, text: string) => data.subarray(start, start + text.length).toString('latin1') === text;

/** The format from the file's signature, or null if it isn't one of ours. */
export function sniffAudioFormat(data: Buffer): AudioFormat | null {
  if (data.length < 12) return null;
  if (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3) return 'webm'; // EBML (Matroska/WebM)
  if (ascii(data, 0, 'OggS')) return 'ogg';
  if (ascii(data, 0, 'fLaC')) return 'flac';
  if (ascii(data, 0, 'RIFF') && ascii(data, 8, 'WAVE')) return 'wav';
  if (ascii(data, 4, 'ftyp')) return 'mp4'; // also .m4a: the same container
  if (ascii(data, 0, 'ID3')) return 'mp3'; // mp3 with a tag in front
  if (data[0] === 0xff && (data[1] & 0xe0) === 0xe0) return 'mp3'; // a bare mp3 frame
  return null;
}

/** The label without parameters: "audio/webm;codecs=opus" -> "audio/webm". */
export function baseMimeType(mimeType: string | undefined): string {
  return (mimeType ?? '').split(';')[0].trim().toLowerCase();
}

/**
 * Seconds, when the file states its length (wav, flac, mp3, m4a usually do). Browser
 * webm recordings usually don't, so this returns null for them: the 60-second stop in the
 * browser and the size limit cover those. Read from memory; nothing touches the disk.
 */
export async function audioDurationSeconds(data: Buffer, format: AudioFormat): Promise<number | null> {
  try {
    const { format: info } = await parseBuffer(new Uint8Array(data), { mimeType: MIME_TYPE_OF[format], size: data.length }, { duration: false, skipCovers: true });
    return typeof info.duration === 'number' && Number.isFinite(info.duration) ? info.duration : null;
  } catch {
    return null; // unreadable header: let the provider decide
  }
}
