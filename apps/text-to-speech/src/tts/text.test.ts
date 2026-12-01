import { describe, expect, it } from 'vitest';
import { normalizeEnglish, parseDialogue, scriptPieces, speakersOf, splitLong, splitSentences } from './text';
import { castVoices, voicesFor } from './voices';

describe('normalizeEnglish', () => {
  it('reads money, years, times and decimals like people do', () => {
    expect(normalizeEnglish('It cost $12.50 in 1999.')).toBe('It cost 12 dollars and 50 cents in 19 99.');
    expect(normalizeEnglish('Meet at 10:30, not 9:00.')).toBe("Meet at 10 30, not 9 o'clock.");
    expect(normalizeEnglish('Pi is 3.14 and 50% of 2,000.')).toBe('Pi is 3 point 1 4 and 50 percent of 2000.');
    expect(normalizeEnglish('Dr. Smith vs. Mr. Jones')).toBe('Doctor Smith versus Mister Jones');
  });
});

describe('splitting', () => {
  it('splits sentences but not abbreviations or decimals', () => {
    expect(splitSentences('Hello there. Dr. Who is here! Pi is 3.14 today? Yes.')).toEqual(['Hello there.', 'Dr. Who is here!', 'Pi is 3.14 today?', 'Yes.']);
    expect(splitSentences('No end punctuation')).toEqual(['No end punctuation']);
  });

  it('breaks long sentences at commas', () => {
    const s = 'This is a fairly long sentence, with a comma in the middle, and it keeps going for a while longer than it should.';
    const parts = splitLong(s, 60);
    expect(parts.every((p) => p.length <= 60)).toBe(true);
    expect(parts.join(' ')).toBe(s);
  });

  it('turns paragraphs, lines and [pause] markers into pauses', () => {
    const p = scriptPieces('One. Two.\nThree [pause 2s] four.\n\nFive.', 300);
    expect(p.map((x) => x.text)).toEqual(['One.', 'Two.', 'Three', 'four.', 'Five.']);
    expect(p[1].pause).toBeCloseTo(0.3);
    expect(p[2].pause).toBeCloseTo(2);
    expect(p[3].pause).toBeCloseTo(0.55);
    expect(scriptPieces('A [pause] B', 300)[0].pause).toBeCloseTo(0.6);
  });
});

describe('dialogue', () => {
  it('parses speakers and continuation lines', () => {
    const lines = parseDialogue('Alex: Hi there!\nSam: Hello.\nHow are you?\nAlex: Great.');
    expect(lines).toEqual([
      { speaker: 'Alex', text: 'Hi there!' },
      { speaker: 'Sam', text: 'Hello.\nHow are you?' },
      { speaker: 'Alex', text: 'Great.' },
    ]);
    expect(speakersOf(lines)).toEqual(['Alex', 'Sam']);
    expect(parseDialogue('Visit https://example.com today')[0].speaker).toBe('Narrator');
  });

  it('casts different voices to speakers', () => {
    const cast = castVoices('en-us', 3);
    expect(new Set(cast).size).toBe(3);
    expect(cast.every((id) => voicesFor('en-us').some((v) => v.id === id))).toBe(true);
  });
});
