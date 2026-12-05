// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { threeWayMerge } from '../threeWayMerge';

const base = 'one\ntwo\nthree\nfour\nfive\n';

describe('threeWayMerge', () => {
  it('combines changes to different lines', () => {
    const ours = 'ONE\ntwo\nthree\nfour\nfive\n';
    const theirs = 'one\ntwo\nthree\nfour\nFIVE\nsix\n';
    expect(threeWayMerge(base, ours, theirs)).toBe('ONE\ntwo\nthree\nfour\nFIVE\nsix\n');
  });

  it('takes a change made identically on both sides once', () => {
    const both = 'one\nTWO\nthree\nfour\nfive\n';
    expect(threeWayMerge(base, both, both)).toBe(both);
  });

  it('takes the only side that changed', () => {
    const theirs = 'one\ntwo\n3\nfour\nfive\n';
    expect(threeWayMerge(base, base, theirs)).toBe(theirs);
  });

  it('refuses overlapping different changes instead of picking one', () => {
    expect(threeWayMerge(base, 'one\nmine\nthree\nfour\nfive\n', 'one\ntheirs\nthree\nfour\nfive\n')).toBeNull();
  });

  it('refuses two different insertions at the same point', () => {
    expect(threeWayMerge(base, 'one\nA\ntwo\nthree\nfour\nfive\n', 'one\nB\ntwo\nthree\nfour\nfive\n')).toBeNull();
  });

  it('keeps line endings and a missing final newline', () => {
    const b = 'a\r\nb\r\nc';
    expect(threeWayMerge(b, 'A\r\nb\r\nc', 'a\r\nb\r\nC')).toBe('A\r\nb\r\nC');
  });
});
