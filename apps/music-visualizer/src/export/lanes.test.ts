import { describe, expect, it } from 'vitest';
import { keyFrameFlags, planStretches } from './lanes';

const keysOf = (k: Uint8Array) => Array.from(k.keys()).filter((i) => k[i]);

describe('lanes', () => {
    it('puts key frames every 2 seconds, starting with the first frame', () => {
        expect(keysOf(keyFrameFlags(600, 1 / 60, 2))).toEqual([0, 120, 240, 360, 480]);
        expect(keysOf(keyFrameFlags(301, 1 / 30, 2))).toEqual([0, 60, 120, 180, 240, 300]);
        // a long video: no drift from adding up 1/60 s
        const long = keysOf(keyFrameFlags(60 * 3600, 1 / 60, 2));
        expect(long.length).toBe(1800);
        expect(long.every((k, i) => k === i * 120)).toBe(true);
    });

    it('cuts the video into stretches that start on key frames and cover every frame once', () => {
        for (const [frames, fps] of [
            [1200, 60],
            [1234, 60],
            [905, 30],
        ]) {
            const key = keyFrameFlags(frames, 1 / fps, 2);
            for (const seconds of [2, 4, 6]) {
                const st = planStretches(key, 2, seconds);
                expect(st[0].start).toBe(0);
                expect(st[st.length - 1].end).toBe(frames);
                for (let i = 0; i < st.length; i++) {
                    expect(key[st[i].start]).toBe(1);
                    if (i > 0) expect(st[i].start).toBe(st[i - 1].end);
                    // whole key frame intervals of `seconds`, except the last stretch
                    if (i < st.length - 1) expect(st[i].end - st[i].start).toBe(seconds * fps);
                    else expect(st[i].end - st[i].start).toBeLessThanOrEqual(seconds * fps);
                }
            }
        }
    });

    it('makes one stretch of a video shorter than a key frame interval', () => {
        expect(planStretches(keyFrameFlags(50, 1 / 60, 2), 2)).toEqual([{ start: 0, end: 50 }]);
    });
});
