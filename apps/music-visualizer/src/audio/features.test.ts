import { describe, expect, it } from 'vitest';
import { analyzeMono } from './analysis';
import { FeatureExtractor, type Features } from './features';
import { synthTrack } from './synth';

/** The first field (or array element) in which two feature sets differ, or null; exact. */
function difference(a: Features, b: Features): string | null {
    for (const k of Object.keys(a) as (keyof Features)[]) {
        const x = a[k];
        const y = b[k];
        if (x instanceof Float32Array && y instanceof Float32Array) {
            if (x.length !== y.length) return `${k}.length`;
            for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return `${k}[${i}]`;
        } else if (x !== y && !(Number.isNaN(x) && Number.isNaN(y))) return k;
    }
    return null;
}

describe('features', () => {
    it('a clone goes on exactly as the original, and leaves it alone', () => {
        const s = synthTrack({ bpm: 150, parts: [{ bars: 2, kicks: false, pads: true, build: true }, { bars: 4, kicks: true, hats: true, reverseBass: true }] });
        const { env, interp } = analyzeMono(s.mono, s.sampleRate);
        const audio = { channels: [s.mono], sampleRate: s.sampleRate, duration: s.duration };
        const dt = 1 / 60;
        const a = new FeatureExtractor(audio);
        a.setAnalysis(env, interp);
        for (let i = 0; i < 150; i++) a.compute(i * dt, dt);
        const b = a.clone();
        // the clone runs ahead first: the original must not notice
        const ahead: Features[] = [];
        for (let i = 150; i < 330; i++) ahead.push(structuredClone(b.compute(i * dt, dt)));
        // a third extractor that never stopped is the reference for both
        const c = new FeatureExtractor(audio);
        c.setAnalysis(env, interp);
        for (let i = 0; i < 330; i++) {
            const fc = c.compute(i * dt, dt);
            if (i < 150) continue;
            expect(difference(a.compute(i * dt, dt), fc)).toBeNull();
            expect(difference(ahead[i - 150], fc)).toBeNull();
        }
        expect(ahead.some((f) => f.kickHit > 0)).toBe(true);
    });
});
