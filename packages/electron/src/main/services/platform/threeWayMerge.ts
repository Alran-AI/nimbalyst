/**
 * Line-based three-way merge for text files that changed both locally and in Ottili Files.
 *
 * Returns the merged text when the two sides changed different lines (or made the same change),
 * and `null` when they touched overlapping lines differently. A `null` is a real conflict: the
 * caller keeps both versions and never picks one silently.
 */
import { diffArrays } from 'diff';

interface Hunk {
  /** First base line replaced. */
  start: number;
  /** One past the last base line replaced (`start` for a pure insertion). */
  end: number;
  lines: string[];
}

function splitLines(text: string): string[] {
  // Keep line endings on each line so a merge reproduces them exactly.
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function hunksOf(base: string[], side: string[]): Hunk[] {
  const hunks: Hunk[] = [];
  let index = 0;
  let open: Hunk | null = null;
  for (const part of diffArrays(base, side)) {
    const count = part.count ?? part.value.length;
    if (!part.added && !part.removed) {
      if (open) { hunks.push(open); open = null; }
      index += count;
      continue;
    }
    if (!open) open = { start: index, end: index, lines: [] };
    if (part.removed) {
      index += count;
      open.end = index;
    } else {
      open.lines.push(...part.value);
    }
  }
  if (open) hunks.push(open);
  return hunks;
}

const same = (a: Hunk, b: Hunk) =>
  a.start === b.start && a.end === b.end && a.lines.length === b.lines.length && a.lines.every((line, i) => line === b.lines[i]);

/** Two hunks collide when their base ranges overlap, or both insert at the same point. */
function collide(a: Hunk, b: Hunk): boolean {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  return a.start < Math.max(b.end, b.start + 1) && b.start < Math.max(a.end, a.start + 1);
}

export function threeWayMerge(base: string, ours: string, theirs: string): string | null {
  if (ours === theirs) return ours;
  if (ours === base) return theirs;
  if (theirs === base) return ours;
  const baseLines = splitLines(base);
  const mine = hunksOf(baseLines, splitLines(ours));
  const other = hunksOf(baseLines, splitLines(theirs));

  const merged: Hunk[] = [...mine];
  for (const hunk of other) {
    const clash = mine.find((candidate) => collide(candidate, hunk));
    if (clash) {
      if (same(clash, hunk)) continue;
      return null;
    }
    merged.push(hunk);
  }
  merged.sort((a, b) => a.start - b.start || a.end - b.end);

  const out: string[] = [];
  let cursor = 0;
  for (const hunk of merged) {
    out.push(...baseLines.slice(cursor, hunk.start), ...hunk.lines);
    cursor = hunk.end;
  }
  out.push(...baseLines.slice(cursor));
  return out.join('');
}
