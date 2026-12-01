import { describe, expect, it, vi } from 'vitest';

vi.mock('../assets/demo.mp3', () => ({ default: 'demo.mp3' }));

describe('parseTrackName', () => {
    it('splits artist and title and strips track numbers', async () => {
        const { parseTrackName } = await import('./session');
        expect(parseTrackName('Headhunterz - Dragonborn.mp3')).toEqual({ artist: 'Headhunterz', title: 'Dragonborn' });
        expect(parseTrackName('01. Artist Name - Track Title (Extended Mix).flac')).toEqual({ artist: 'Artist Name', title: 'Track Title (Extended Mix)' });
        expect(parseTrackName('my_song.wav')).toEqual({ artist: '', title: 'my song' });
    });
});

describe('trackMeta', () => {
    it('takes the artist and title from the file name', async () => {
        const { trackMeta } = await import('./session');
        expect(trackMeta('Headhunterz - Dragonborn.mp3', { artist: 'Someone', title: 'Old' })).toEqual({ artist: 'Headhunterz', title: 'Dragonborn' });
    });

    it('drops the new-project placeholder when the name has no artist', async () => {
        const { trackMeta } = await import('./session');
        const { createDefaultProject } = await import('../project/defaults');
        expect(trackMeta('beat.wav', createDefaultProject().meta)).toEqual({ artist: '', title: 'beat' });
    });

    it('keeps an artist the user typed when the name has none', async () => {
        const { trackMeta } = await import('./session');
        expect(trackMeta('beat.wav', { artist: 'DJ Test', title: 'Old' })).toEqual({ artist: 'DJ Test', title: 'beat' });
    });
});
