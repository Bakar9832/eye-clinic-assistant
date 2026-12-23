import { useState } from 'react';

export const DOB_MISMATCH = "That date of birth doesn't match our records. Please try again.";

/** The second check before a care plan opens from its link. Who checks the date is up to the page. */
export function CarePlanDobForm({ onSubmit, checking = false, error }: { onSubmit: (dateOfBirth: string) => void; checking?: boolean; error?: string | null }) {
  const [dob, setDob] = useState('');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(dob);
      }}
      aria-label="Confirm your date of birth"
      className="card space-y-4 p-5"
    >
      <div>
        <h2 className="text-xl">Your care plan</h2>
        <p className="mt-1 text-ink-muted">To keep it private, please confirm your date of birth.</p>
      </div>
      <input
        type="date"
        aria-label="Date of birth"
        required
        value={dob}
        onChange={(e) => setDob(e.target.value)}
        className="block w-full rounded-lg border border-line bg-white px-3 py-3 text-lg tabular-nums"
      />
      <button disabled={!dob || checking} className="btn-primary w-full px-4 py-3 text-lg">
        {checking ? 'Checking…' : 'Show my care plan'}
      </button>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
