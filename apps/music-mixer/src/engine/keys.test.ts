import { describe, expect, it } from 'vitest';
import { camelotName, fromCamelot, keyDistance, keyMatch, keyName, keyShort } from './keys';

describe('keys', () => {
  it('names keys and Camelot codes', () => {
    expect(keyName(0)).toBe('C major');
    expect(keyName(21)).toBe('A minor');
    expect(keyShort(13)).toBe('C♯m');
    expect(keyShort(3)).toBe('E♭');
    expect(camelotName(0)).toBe('8B');
    expect(camelotName(21)).toBe('8A');
    expect(camelotName(7)).toBe('9B');
    expect(camelotName(16)).toBe('9A');
    expect(camelotName(11)).toBe('1B');
    expect(camelotName(20)).toBe('1A');
    expect(camelotName(null)).toBe('');
    for (let k = 0; k < 24; k++) {
      const [n, l] = [parseInt(camelotName(k)), camelotName(k).endsWith('A')];
      expect(fromCamelot(n, l)).toBe(k);
    }
  });

  it('measures how well keys mix', () => {
    expect(keyDistance(0, 0)).toBe(0);
    expect(keyDistance(0, 21)).toBe(1); // relative minor
    expect(keyDistance(0, 7)).toBe(1); // a fifth up
    expect(keyDistance(0, 5)).toBe(1); // a fifth down
    expect(keyDistance(0, 2)).toBe(2);
    expect(keyDistance(0, 6)).toBe(6);
    expect(keyMatch(0, 21)).toBe('good');
    expect(keyMatch(0, 6)).toBe('clash');
    expect(keyMatch(null, 6)).toBeNull();
  });
});
