const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { cases, padMs, fixtures, generate, preflight } = require('../scripts/audio-lab.cjs');

function cleanTemp(dir) {
  assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
  assert.match(path.basename(dir), /^quill-(audio-lab|lab-input)-[a-zA-Z0-9]+$/);
  fs.rmSync(dir, { recursive: true, force: true });
}

test('audio lab uses the same mono PCM samples in both arms with only digital silence outside clips', () => {
  const { whole, clips } = fixtures();
  assert.equal(whole.toString('ascii', 0, 4), 'RIFF');
  const bytesPerMs = whole.readUInt32LE(28) / 1000;
  assert.equal(bytesPerMs, 32);
  for (const [i, { from, to }] of cases.entries()) {
    const pcm = clips[i].subarray(44);
    const pad = bytesPerMs * padMs;
    assert.equal(pcm.length, bytesPerMs * (to - from) + 2 * pad);
    assert.deepEqual(pcm.subarray(pad, -pad), whole.subarray(44 + from * bytesPerMs, 44 + to * bytesPerMs));
    assert.ok(!pcm.subarray(0, pad).some(Boolean) && !pcm.subarray(-pad).some(Boolean));
  }
  assert.ok(whole.subarray(44 + cases[1].to * bytesPerMs, 44 + (cases[1].to + 50) * bytesPerMs).some(Boolean));
});

test('standalone lab generates an isolated synthetic project, rejects late playback after hiding', t => {
  const dir = generate();
  t.after(() => cleanTemp(dir));
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
  assert.equal(JSON.parse(read('project.config.json')).appid, 'touristappid');
  const events = {};
  let plays = 0, page, app, disposed = false;
  const audio = { play() { plays++; }, stop() {}, destroy() { disposed = true; }, seek() {} };
  for (const type of ['Play', 'Canplay', 'Seeked', 'Pause', 'TimeUpdate', 'Ended', 'Error']) {
    audio['on' + type] = callback => { events[type] = callback; };
  }
  const context = vm.createContext({
    App(value) { app = value; }, getApp: () => app, Page(value) { page = value; },
    wx: { createInnerAudioContext: () => audio }, setTimeout, setInterval, clearTimeout, clearInterval
  });
  vm.runInContext(read('app.js'), context);
  vm.runInContext(read('lab.js'), context);
  page.setData = value => Object.assign(page.data, value);
  page.onLoad();
  page.suite();
  assert.equal(audio.src, '/whole.wav');
  page.onHide();
  events.Canplay(); events.Seeked(); events.Ended();
  assert.equal(plays, 0);
  assert.equal(disposed, true);
  assert.equal(page.results().length, 0);
  assert.equal(page.data.running, false);
});

test('generator rejects in-repository output and mixed private inputs without printing their paths', () => {
  const run = args => spawnSync(process.execPath, [require.resolve('../scripts/audio-lab.cjs'), ...args], {
    env: { ...process.env, TMPDIR: __dirname, TMP: __dirname, TEMP: __dirname }, encoding: 'utf8'
  });
  const unsafe = run([]);
  assert.equal(unsafe.status, 1);
  assert.match(unsafe.stderr, /临时目录/);
  const mixed = run(['--local-app', '--source', 'private-synthetic-filename']);
  assert.equal(mixed.status, 1);
  assert.match(mixed.stderr, /不可指定外部文件/);
  assert.doesNotMatch(mixed.stderr + mixed.stdout, /private-synthetic-filename/);
});

test('external preflight validates source digest, timing and counts without exposing filenames or text', async t => {
  const clips = fs.mkdtempSync(path.join(os.tmpdir(), 'quill-lab-input-'));
  t.after(() => cleanTemp(clips));
  const chapter = path.join(clips, 'chapter.json'), source = path.join(clips, 'audio.wav');
  const { whole } = fixtures();
  fs.writeFileSync(source, whole);
  fs.writeFileSync(path.join(clips, 's1.mp3'), 'placeholder'); // Presence only. No codec check.
  const sentence = { id: 's1', text: 'synthetic', duration: 0.9,
    sourceTiming: { start: 0.2, end: 0.7, timebase: 'chapter_seconds' },
    padding: { method: 'digital_silence', leadingSilence: 0.2, trailingSilence: 0.2 } };
  const input = { chapterDuration: 9.78, sentenceSource: { sha256: crypto.createHash('sha256').update(whole).digest('hex') },
    sentences: [sentence, { ...sentence, id: 's2' }, { duration: null }] };
  const save = () => fs.writeFileSync(chapter, JSON.stringify(input));
  save();
  assert.deepEqual(await preflight({ chapter, source, clips }), { available: 2, controls: 1, missing: 1, referenceMs: 900 });
  sentence.duration = 0.91;
  save();
  await assert.rejects(preflight({ chapter, source, clips }), /时间区间/);
  sentence.duration = 0.9;
  sentence.id = '../other';
  save();
  await assert.rejects(preflight({ chapter, source, clips }), /标识/);
  sentence.id = 's1';
  sentence.sourceTiming.end = 12;
  save();
  await assert.rejects(preflight({ chapter, source, clips }), /时间区间/);
  fs.writeFileSync(source, 'different');
  await assert.rejects(preflight({ chapter, source, clips }), /摘要/);
});
