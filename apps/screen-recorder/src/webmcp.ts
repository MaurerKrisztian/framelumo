/**
 * Screen Recorder tools for AI agents (WebMCP). Starting a recording needs the user's own click
 * (the browser asks them what to share), so agents can follow, pause and stop a recording and
 * find the saved files, but not start one.
 */
import { defineTool, jsonResult, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import { fileName } from './recorder/library';
import { getRecorder, getSession, stopRecording, togglePause } from './session';

const state = () => {
  const s = getSession();
  const rec = getRecorder();
  return {
    phase: s.phase,
    paused: s.paused,
    ...(s.liveSize ? { size: s.liveSize } : {}),
    ...(rec && s.phase === 'recording' ? { seconds: Math.round(rec.elapsed) } : {}),
    system_audio: s.capturingSystemAudio,
    ...(s.error ? { error: s.error } : {}),
    ...(s.review ? { last_recording: { name: fileName(s.review.meta), duration_seconds: Math.round(s.review.meta.duration), my_files_key: `recording:${s.review.meta.id}` } } : {}),
    note: s.phase === 'setup' ? 'To record, the user clicks "Start recording" and picks what to share; agents cannot start it.' : undefined,
  };
};

export function recorderTools(): AnyTool[] {
  return [
    defineTool({
      name: 'recorder_get_state',
      title: 'Recorder status',
      description: 'Whether a recording is being set up, counted down, recorded (and paused), saved or reviewed, and the last recording.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => jsonResult(state()),
    }),
    defineTool({
      name: 'recorder_list_recordings',
      title: 'List recordings',
      description: 'The saved screen recordings (newest first) with their My files keys, to open them in other tools.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () =>
        jsonResult({
          recordings: getSession().recordings.map((r) => ({ key: `recording:${r.id}`, name: fileName(r), duration_seconds: Math.round(r.duration), width: r.width, height: r.height, bytes: r.size, created: new Date(r.createdAt).toISOString() })),
        }),
    }),
    defineTool<{ paused: boolean }>({
      name: 'recorder_pause',
      title: 'Pause or resume',
      description: 'Pauses or resumes the recording in progress.',
      inputSchema: { type: 'object', properties: { paused: { type: 'boolean' } }, required: ['paused'] },
      execute: ({ paused }) => {
        const s = getSession();
        if (s.phase !== 'recording') throw new ToolError('Nothing is being recorded.');
        if (s.paused !== paused) togglePause();
        return paused ? 'Paused.' : 'Recording again.';
      },
    }),
    defineTool({
      name: 'recorder_stop',
      title: 'Stop recording',
      description: 'Stops the recording in progress and saves it (it appears in My files).',
      inputSchema: { type: 'object', properties: {} },
      execute: async (_a, { signal }) => {
        const s = getSession();
        if (s.phase !== 'recording') throw new ToolError(`Nothing is being recorded (the recorder is in "${s.phase}").`);
        await stopRecording();
        await waitFor(() => getSession().phase !== 'saving', { signal, timeout: 5 * 60_000, what: 'the recording to be saved' });
        return jsonResult(state(), 'Stopped and saved.');
      },
    }),
  ];
}
