// Generates the small media files in e2e/fixtures/. They are committed, so running the tests
// doesn't need ffmpeg; run this only to change them.
//
//   pnpm --filter @framelumo/e2e fixtures      (needs ffmpeg, 7zz, tar and xz on PATH)
//
// solid.rar can't be made here (nothing free writes RAR): it is
// test_read_format_rar5_multiple_files_solid.rar from libarchive's test suite (BSD-2-Clause),
// a solid RAR5 archive with four 4 kB files, test1.bin to test4.bin.
//
// Audio clips are not here: the tests synthesize WAV files in code (support/media.ts), where
// each test can say exactly what it needs (a beat at 120 BPM, a long pause…).
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
mkdirSync(out, { recursive: true });
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit' });

// The everyday case: a phone/camera style MP4, H.264 + AAC, 640×360 @ 30 fps, 3 s, key frame every second.
ffmpeg(
  '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=3',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=48000',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-g', '30', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-shortest', '-movflags', '+faststart',
  join(out, 'clip.mp4'),
);

// A second clip with another size, frame rate and container: VP9 + Opus WebM, 480×270 @ 25 fps, 2 s.
ffmpeg(
  '-f', 'lavfi', '-i', 'testsrc=size=480x270:rate=25:duration=2',
  '-f', 'lavfi', '-i', 'sine=frequency=660:duration=2:sample_rate=48000',
  '-c:v', 'libvpx-vp9', '-b:v', '150k', '-deadline', 'realtime', '-cpu-used', '8', '-g', '25',
  '-c:a', 'libopus', '-b:a', '64k', '-shortest',
  join(out, 'clip.webm'),
);

// A black 640×360 MP4 with a tone, 3 s: anything bright in it was drawn by a tool (burned-in captions).
ffmpeg(
  '-f', 'lavfi', '-i', 'color=c=black:size=640x360:rate=30:duration=3',
  '-f', 'lavfi', '-i', 'sine=frequency=330:duration=3:sample_rate=48000',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-g', '30', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '32k', '-ac', '2', '-shortest', '-movflags', '+faststart',
  join(out, 'black.mp4'),
);

// A shaky handheld-style clip for the stabilizer, 640×360 @ 30 fps, 3 s: a detailed still (a corner
// of the Mandelbrot set) filmed by a "camera" that pans slowly while it wobbles and rolls.
{
  const work = mkdtempSync(join(tmpdir(), 'framelumo-shaky-'));
  const still = join(work, 'scene.png');
  ffmpeg(
    '-f', 'lavfi', '-i', 'mandelbrot=size=1280x720:rate=1:start_x=-0.7436447860:start_y=0.1318252536:start_scale=0.0006:end_scale=0.0006:end_pts=1:maxiter=300,gblur=sigma=1.2',
    '-frames:v', '1', still,
  );
  ffmpeg(
    '-loop', '1', '-framerate', '30', '-i', still,
    '-f', 'lavfi', '-i', 'sine=frequency=520:duration=3:sample_rate=48000',
    '-t', '3',
    '-vf', "rotate=a='0.010*sin(2*PI*t*2.7)+0.005*sin(2*PI*t*5.3)':c=black,crop=960:540:x='150+26*sin(2*PI*t*2.3)+11*sin(2*PI*t*6.1)+30*t':y='90+19*sin(2*PI*t*3.1)+8*sin(2*PI*t*7.9)',scale=640:360,format=yuv420p",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-g', '30',
    '-c:a', 'aac', '-b:a', '64k', '-ac', '2', '-shortest', '-movflags', '+faststart',
    join(out, 'shaky.mp4'),
  );
  rmSync(work, { recursive: true, force: true });
}

// Colourful pictures: a big high-quality JPEG (worth compressing) and a small PNG.
ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=1280x960', '-frames:v', '1', '-q:v', '1', join(out, 'photo.jpg'));
ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=640x480', '-frames:v', '1', join(out, 'photo.png'));

// Subtitles for the 3 s clips.
writeFileSync(
  join(out, 'captions.srt'),
  ['1', '00:00:00,200 --> 00:00:01,400', 'Hello from the test suite', '', '2', '00:00:01,600 --> 00:00:02,800', 'Second caption line', ''].join('\n'),
);

// Archives made by other programs, for Zip & Unzip to open: a 7Z locked with a password (file
// names hidden too) and a TAR.XZ.
const work = mkdtempSync(join(tmpdir(), 'framelumo-fixtures-'));
mkdirSync(join(work, 'Trip'));
copyFileSync(join(out, 'photo.png'), join(work, 'Trip', 'photo.png'));
writeFileSync(join(work, 'Trip', 'notes.txt'), 'Packed by 7-Zip with a password.\n');
rmSync(join(out, 'secret.7z'), { force: true });
execFileSync('7zz', ['a', '-t7z', '-pframelumo', '-mhe=on', join(out, 'secret.7z'), 'Trip'], { cwd: work, stdio: 'ignore' });
mkdirSync(join(work, 'docs'));
writeFileSync(join(work, 'docs', 'readme.md'), '# Hello from a TAR.XZ\n');
copyFileSync(join(out, 'captions.srt'), join(work, 'docs', 'captions.srt'));
execFileSync('tar', ['-cJf', join(out, 'docs.tar.xz'), 'docs'], { cwd: work });
rmSync(work, { recursive: true, force: true });

for (const f of ['clip.mp4', 'clip.webm', 'black.mp4', 'shaky.mp4', 'photo.jpg', 'photo.png', 'captions.srt', 'secret.7z', 'docs.tar.xz', 'solid.rar']) {
  console.log(`${f.padEnd(14)} ${(statSync(join(out, f)).size / 1024).toFixed(1)} kB`);
}
