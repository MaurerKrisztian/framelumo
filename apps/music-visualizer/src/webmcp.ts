// Music visualizer tools for AI agents (WebMCP). Loaded only when the browser has WebMCP. They use the
// same stores, presets and exporter as the app, so every change shows up on screen and can be undone.
import { defineTool, jsonResult, registerTools, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import { engineImages, preview } from './app/preview';
import { appStore, getAudioBuffer, loadAudio, player, reactOptions } from './app/session';
import { safeFileName, supportsWebCodecs } from './export/settings';
import { ensureFont, fontsVersion, fontWeight } from './project/fonts';
import { applyPreset, PRESET_GROUPS, PRESETS, surprise } from './project/presets';
import { projectStore } from './project/store';
import { RESOLUTIONS } from './project/types';

const site = () => import('@framelumo/webmcp/site');

function describe() {
    const a = appStore.get();
    const p = projectStore.get();
    return {
        track: a.track ? { name: a.track.name, duration_seconds: Math.round(a.track.duration * 10) / 10, demo: a.track.isDemo } : null,
        status: a.stage,
        ...(a.message ? { message: a.message } : {}),
        ...(a.interp ? { bpm: Math.round(a.interp.bpm), drops: a.interp.drops.length } : {}),
        look: p.name,
        title: p.meta.title,
        artist: p.meta.artist,
        export: { resolution: p.export.resolution, fps: p.export.fps, format: p.export.format, quality: p.export.quality },
        exporting: a.exporting,
    };
}

const ready = (signal: AbortSignal) =>
    waitFor(
        () => {
            const a = appStore.get();
            if (a.stage === 'error') throw new ToolError(a.message || 'The audio could not be read.');
            return a.stage === 'ready' ? a : null;
        },
        { signal, timeout: 10 * 60_000, what: 'the track to be analysed', interval: 300 },
    );

function tools(): AnyTool[] {
    return [
        defineTool({
            name: 'visualizer_get_state',
            title: 'Music visualizer status',
            description: 'The loaded track (length, tempo, drops), the look, the title and artist shown, and the export settings.',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: true },
            execute: () => jsonResult(describe()),
        }),
        defineTool<{ file?: string; url?: string }>({
            name: 'visualizer_open_audio',
            title: 'Open a song',
            description: 'Loads a song or podcast (My files key or URL; video files work too, their sound is used) and analyses its beats, tempo and drops.',
            inputSchema: {
                type: 'object',
                properties: { file: { type: 'string', description: 'Key of an audio or video file in My files.' }, url: { type: 'string' } },
            },
            execute: async (a, { signal }) => {
                const { resolveFileInput } = await site();
                const f = await resolveFileInput(a, ['audio', 'video'], signal);
                await loadAudio(f, f.name, { autoMeta: true });
                await ready(signal);
                return jsonResult(describe(), `Loaded "${f.name}".`);
            },
        }),
        defineTool<{ group?: string }>({
            name: 'visualizer_list_looks',
            title: 'List looks',
            description: `Lists the visual looks (presets) by group: ${PRESET_GROUPS.map((g) => g.id).join(', ')}.`,
            inputSchema: { type: 'object', properties: { group: { type: 'string', enum: PRESET_GROUPS.map((g) => g.id) } } },
            annotations: { readOnlyHint: true },
            execute: ({ group }) => jsonResult({ looks: PRESETS.filter((p) => !group || p.group === group).map((p) => ({ id: p.id, name: p.name, group: p.group, tags: p.tags })) }),
        }),
        defineTool<{ look: string }>({
            name: 'visualizer_set_look',
            title: 'Choose a look',
            description: 'Applies a look by id (see visualizer_list_looks), or "surprise" for a random one with a random palette. Title, artist and export settings are kept.',
            inputSchema: { type: 'object', properties: { look: { type: 'string', minLength: 1 } }, required: ['look'] },
            execute: ({ look }) => {
                const current = projectStore.get();
                if (look === 'surprise') projectStore.set(surprise(current));
                else {
                    const preset = PRESETS.find((p) => p.id === look || p.name.toLowerCase() === look.toLowerCase());
                    if (!preset) throw new ToolError(`There is no look "${look}". Call visualizer_list_looks.`);
                    projectStore.set(applyPreset(current, preset));
                }
                return jsonResult(describe(), 'Look applied.');
            },
        }),
        defineTool<{ title?: string; artist?: string }>({
            name: 'visualizer_set_text',
            title: 'Set the title and artist',
            description: 'Sets the song title and artist shown in the video.',
            inputSchema: { type: 'object', properties: { title: { type: 'string', maxLength: 200 }, artist: { type: 'string', maxLength: 200 } } },
            execute: ({ title, artist }) => {
                projectStore.update((p) => {
                    if (title !== undefined) p.meta.title = title;
                    if (artist !== undefined) p.meta.artist = artist;
                });
                return jsonResult(describe());
            },
        }),
        defineTool<{ resolution?: string; fps?: number; format?: 'mp4' | 'webm'; quality?: 'standard' | 'high' | 'max'; start?: number; end?: number; download?: boolean }>({
            name: 'visualizer_export',
            title: 'Export the video',
            description: `Renders the visualizer video for the loaded track (or a range of it) and saves it to My files. Resolutions: ${Object.entries(RESOLUTIONS).map(([k, r]) => `${k} (${r.label})`).join(', ')}. Rendering takes about as long as the track or less.`,
            inputSchema: {
                type: 'object',
                properties: {
                    resolution: { type: 'string', enum: Object.keys(RESOLUTIONS) },
                    fps: { type: 'integer', enum: [24, 30, 60] },
                    format: { type: 'string', enum: ['mp4', 'webm'] },
                    quality: { type: 'string', enum: ['standard', 'high', 'max'] },
                    start: { type: 'number', minimum: 0, description: 'Seconds.' },
                    end: { type: 'number', minimum: 0, description: 'Seconds.' },
                    download: { type: 'boolean' },
                },
            },
            execute: async (a, { signal }) => {
                if (!supportsWebCodecs()) throw new ToolError('This browser cannot export video (no WebCodecs). Use a recent Chrome or Edge.');
                if (appStore.get().exporting) throw new ToolError('An export is running already.');
                await ready(signal);
                const buffer = getAudioBuffer();
                const st = appStore.get();
                if (!buffer || !st.env || !st.interp) throw new ToolError('Load a track first (visualizer_open_audio).');
                const project = projectStore.get();
                const ex = project.export;
                const res = RESOLUTIONS[a.resolution ?? ex.resolution] ?? RESOLUTIONS['1080p'];
                const format = a.format ?? ex.format;
                const start = Math.max(0, a.start ?? ex.rangeStart ?? 0);
                const end = Math.min(buffer.duration, a.end ?? ex.rangeEnd ?? buffer.duration);
                if (end - start < 0.5) throw new ToolError('The range is too short.');
                const base = [project.meta.artist, project.meta.title].filter(Boolean).join(' - ') || st.track?.name.replace(/\.[^.]+$/, '') || 'visualizer';
                const fileName = `${safeFileName(base)}.${format}`;
                player.pause();
                appStore.update((s) => {
                    s.playing = false;
                    s.exporting = true;
                }, false);
                await ensureFont(project.text.font);
                await document.fonts.ready;
                preview.paused = true;
                try {
                    const { exportVideo } = await import('./export/exporter');
                    const result = await exportVideo(
                        project,
                        { width: res.w, height: res.h, fps: a.fps ?? ex.fps, format, quality: a.quality ?? ex.quality, start, end, audioFadeOut: ex.audioFadeOut, fileName },
                        { buffer, env: st.env, interp: st.interp, images: engineImages(project), react: reactOptions(project), fontWeight, fontsVersion },
                        () => {},
                        signal,
                    );
                    if (!result.blob) throw new ToolError('The export produced no file.');
                    const { saveOutput } = await site();
                    return jsonResult({ ...(await saveOutput(new File([result.blob], result.fileName, { type: result.blob.type || `video/${format}` }), { from: 'music-visualizer', download: a.download })), seconds: Math.round(result.seconds) }, `Exported "${result.fileName}".`);
                } finally {
                    preview.paused = false;
                    appStore.update((s) => void (s.exporting = false), false);
                }
            },
        }),
    ];
}

/** Registers the music visualizer's tools and the shared ones. */
export async function registerVisualizerTools(): Promise<void> {
    registerTools(tools());
    (await site()).registerSiteTools('music-visualizer');
}
