import { describe, expect, it } from 'vitest';
import { analyzeMono } from '../audio/analysis';
import { mulberry32 } from '../audio/dsp';
import { FeatureExtractor, type Features } from '../audio/features';
import { synthTrack } from '../audio/synth';
import { createDefaultProject } from '../project/defaults';
import { PARTICLE_MODES } from '../project/types';
import { ParticleSystem, PARTICLE_STRIDE } from './particles';

/** The features of a few seconds of a synthetic track with kicks and a drop, 60 per second. */
function frames(seconds: number): Features[] {
    const s = synthTrack({ bpm: 140, parts: [{ bars: 2, kicks: false, pads: true, build: true }, { bars: 6, kicks: true, hats: true }] });
    const { env, interp } = analyzeMono(s.mono, s.sampleRate);
    const fe = new FeatureExtractor({ channels: [s.mono], sampleRate: s.sampleRate, duration: s.duration });
    fe.setAnalysis(env, interp);
    const out: Features[] = [];
    for (let i = 0; i < seconds * 60; i++) out.push(structuredClone(fe.compute(i / 60, 1 / 60)));
    return out;
}

/** Index of the first value that differs (-1 if none); exact, NaN equal to NaN. */
function firstDifference(a: Float32Array, b: Float32Array): number {
    if (a.length !== b.length) return 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(Number.isNaN(a[i]) && Number.isNaN(b[i]))) return i;
    return -1;
}

describe('particles', () => {
    it('draws the same random numbers as before mulberry32 could be copied', () => {
        // the closure it replaced
        const before = (seed: number) => {
            let a = seed >>> 0;
            return () => {
                a = (a + 0x6d2b79f5) >>> 0;
                let t = a;
                t = Math.imul(t ^ (t >>> 15), t | 1);
                t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
                return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
            };
        };
        for (const seed of [1, 1234, 0xffffffff, -7]) {
            const a = before(seed);
            const b = mulberry32(seed);
            for (let i = 0; i < 1000; i++) expect(b()).toBe(a());
        }
    });

    const features = frames(8);
    for (const mode of PARTICLE_MODES) {
        it(`a copy goes on exactly as the original (${mode})`, () => {
            const settings = { ...createDefaultProject().particles, mode, dropBurst: true };
            const step = (ps: ParticleSystem, f: Features) => ps.update(1 / 60, settings, f, 0.888, 0.5, 0.05, -0.02, 0.3, 0.9);
            const a = new ParticleSystem();
            a.reset(1234);
            const b = new ParticleSystem();
            b.reset(99);
            for (const f of features.slice(0, 200)) {
                step(a, f);
                step(b, f); // b goes its own way first, then becomes a copy
            }
            for (const f of features.slice(200, 260)) step(a, f);
            b.copyFrom(a);
            for (const f of features.slice(260)) {
                step(a, f);
                step(b, f);
                expect(b.count).toBe(a.count);
                expect(firstDifference(b.data.subarray(0, b.count * PARTICLE_STRIDE), a.data.subarray(0, a.count * PARTICLE_STRIDE))).toBe(-1);
            }
            if (mode !== 'none') expect(a.count).toBeGreaterThan(0);
        });
    }
});
