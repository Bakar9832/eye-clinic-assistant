// A line-by-line difference of two texts, for prompt versions. Unchanged lines far from any
// change are counted, not repeated: a page about a change doesn't publish the whole prompt.

export type DiffLine = { kind: 'same' | 'added' | 'removed'; text: string } | { kind: 'gap'; lines: number };

const CONTEXT = 1;

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n/g, '\n').split('\n');
  const b = after.replace(/\r\n/g, '\n').split('\n');
  // Longest common subsequence: length[i][j] is for a from i and b from j.
  const length = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) length[i][j] = a[i] === b[j] ? length[i + 1][j + 1] + 1 : Math.max(length[i + 1][j], length[i][j + 1]);
  }
  const all: { kind: 'same' | 'added' | 'removed'; text: string }[] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      all.push({ kind: 'same', text: a[i++] });
      j++;
    } else if (i < a.length && (j === b.length || length[i + 1][j] >= length[i][j + 1])) all.push({ kind: 'removed', text: a[i++] });
    else all.push({ kind: 'added', text: b[j++] });
  }

  const near = (at: number) => all.slice(Math.max(0, at - CONTEXT), at + CONTEXT + 1).some((l) => l.kind !== 'same');
  const out: DiffLine[] = [];
  all.forEach((line, at) => {
    if (near(at)) return out.push(line);
    const last = out.at(-1);
    if (last?.kind === 'gap') last.lines++;
    else out.push({ kind: 'gap', lines: 1 });
  });
  return out;
}
