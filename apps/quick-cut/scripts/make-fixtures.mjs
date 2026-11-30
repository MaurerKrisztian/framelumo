// Generates small test media files with ffmpeg (used for manual / automated testing).
// Usage: npm run fixtures   (requires ffmpeg on PATH)
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const out = 'test-fixtures';
mkdirSync(out, { recursive: true });
const run = (args) => execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit' });

// H.264 (with B-frames) + AAC, 10 s, 1280x720 @ 30 fps, timecode burned in.
run(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=10', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10:sample_rate=48000',
  '-vf', "drawtext=text='%{pts\\:hms}':x=40:y=40:fontsize=48:fontcolor=white:box=1:boxcolor=black@0.6",
  '-c:v', 'libx264', '-preset', 'veryfast', '-g', '60', '-bf', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-shortest', `${out}/h264-aac.mp4`]);
// VP9 + Opus WebM, 6 s.
run(['-f', 'lavfi', '-i', 'mandelbrot=size=960x540:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=6:sample_rate=48000', '-t', '6',
  '-c:v', 'libvpx-vp9', '-b:v', '1M', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', `${out}/vp9-opus.webm`]);
// Phone-style portrait clip: landscape pixels + rotation metadata (written via stream copy).
run(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=4', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', `${out}/rotated-src.mp4`]);
run(['-i', `${out}/rotated-src.mp4`, '-c', 'copy', '-metadata:s:v:0', 'rotate=90', `${out}/rotated.mp4`]);
// Speech-like audio with silences for the silence remover.
run(['-f', 'lavfi', '-i', "aevalsrc='if(lt(mod(t,3),1.8),0.5*sin(2*PI*220*t)*sin(2*PI*3*t),0)':s=44100:d=12", '-c:a', 'libmp3lame', '-b:a', '128k', `${out}/speech.mp3`]);
run(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=5:sample_rate=44100', `${out}/tone.wav`]);
// Still image.
run(['-f', 'lavfi', '-i', 'testsrc2=size=800x800', '-frames:v', '1', `${out}/image.png`]);
// Spoken English with pauses (for auto subtitles), if the pico2wave TTS is installed.
if (spawnSync('pico2wave', ['--help']).error === undefined) {
  const lines = [
    'Hello and welcome to QuickCut.',
    'This video editor runs entirely in your browser.',
    'Today we are testing automatic subtitles.',
    'The speech recognition model runs on your own device, so nothing is uploaded.',
    'Thanks for watching, and see you next time.',
  ];
  const parts = [];
  lines.forEach((text, i) => {
    execFileSync('pico2wave', ['-l', 'en-US', '-w', `${out}/speech-${i}.wav`, text]);
    parts.push(`file 'speech-${i}.wav'`, `file 'pause.wav'`);
  });
  run(['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '1.2', '-c:a', 'pcm_s16le', `${out}/pause.wav`]);
  writeFileSync(`${out}/speech-list.txt`, parts.join('\n'));
  run(['-f', 'concat', '-safe', '0', '-i', `${out}/speech-list.txt`, '-ar', '48000', `${out}/spoken.wav`]);
  run(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-i', `${out}/spoken.wav`, '-shortest', '-c:v', 'libx264', '-preset', 'veryfast',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', `${out}/spoken.mp4`]);
}
console.log('Fixtures written to', out);
