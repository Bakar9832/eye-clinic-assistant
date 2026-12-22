import { AssistantText } from './AssistantText';
import { LogoMark } from './LogoMark';

export type MessageRole = 'user' | 'assistant' | 'error';

/** One chat bubble: the patient's (accent), the assistant's (white, light markdown) or an error. */
export function Message({ role, text }: { role: MessageRole; text: string }) {
  // The assistant's replies may use light markdown (rendered safely); the patient's own
  // words and error messages stay plain text.
  if (role === 'assistant')
    return (
      <div className="flex items-start gap-3">
        <LogoMark size="sm" />
        <div className="min-w-0 max-w-[85%] rounded-2xl rounded-tl-md border border-line bg-white px-4 py-3 shadow-sm">
          <AssistantText text={text} />
        </div>
      </div>
    );
  const style =
    role === 'user'
      ? 'ml-auto max-w-[85%] rounded-2xl rounded-tr-md bg-accent px-4 py-2.5 text-white shadow-sm'
      : 'max-w-[85%] rounded-2xl border border-red-200 bg-danger-soft px-4 py-2.5 text-red-800';
  return (
    <p role={role === 'error' ? 'alert' : undefined} className={`w-fit whitespace-pre-wrap leading-relaxed ${style}`}>
      {text}
    </p>
  );
}
