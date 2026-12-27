// Isolated WeChat audio test. Only generated test tones can be packaged.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');

const rate = 16000;
const padMs = 200;
const cases = [
  { name: '开头', from: 0, to: 440 },
  { name: '紧邻短音', from: 440, to: 720 },
  { name: '中段', from: 4230, to: 4960 },
  { name: '末尾', from: 9100, to: 9780 }
];

function wav(samples) {
  const file = Buffer.alloc(44 + samples.length * 2);
  file.write('RIFF', 0);
  file.writeUInt32LE(file.length - 8, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20); // PCM, mono
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((value, i) => file.writeInt16LE(value, 44 + 2 * i));
  return file;
}

function fixtures() {
  const frames = ms => Math.round(ms * rate / 1000);
  const whole = new Int16Array(frames(cases.at(-1).to));
  function beep(start, end, hz) {
    for (let i = frames(start); i < frames(end); i++) {
      whole[i] = Math.round(4500 * Math.sin(2 * Math.PI * hz * i / rate));
    }
  }
  // A contrasting guard tone makes a late stop audible without using human speech.
  cases.forEach(({ from, to }, i) => beep(from, to, i === 0 ? 350 : 850));
  beep(720, 890, 1900);
  beep(4060, 4230, 1900);
  beep(4960, 5130, 1900);
  beep(8930, 9100, 1900);
  const clips = cases.map(({ from, to }) => {
    const clip = new Int16Array(frames(to - from + padMs * 2));
    clip.set(whole.subarray(frames(from), frames(to)), frames(padMs));
    return wav(clip);
  });
  return { whole: wav(whole), clips };
}

function generate(useLocalApp = false) {
  let appid = 'touristappid';
  if (useLocalApp) {
    try {
      appid = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'project.config.json'), 'utf8')).appid;
    } catch {
      throw Error('不能读取本地项目配置');
    }
    if (!/^wx[0-9a-f]{16}$/.test(appid)) throw Error('当前项目没有可用的本地 AppID');
  }
  const relative = path.relative(fs.realpathSync(path.join(__dirname, '..')), fs.realpathSync(os.tmpdir()));
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
    throw Error('请将系统临时目录设置在项目外部');
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'quill-audio-lab-'));
  const write = (file, data) => fs.writeFileSync(path.join(project, file), data, { flag: 'wx' });
  write('project.config.json', JSON.stringify({
    appid, projectname: 'Quill-audio-lab', compileType: 'miniprogram',
    libVersion: '3.17.2', setting: { es6: true, enhance: true, urlCheck: true }
  }));
  write('app.json', JSON.stringify({
    pages: ['lab'], window: { navigationBarTitleText: '音频边界对照', navigationBarBackgroundColor: '#f2f5f2' }
  }));
  write('app.js', 'App(' + JSON.stringify({ cases, padMs }) + ');');
  for (const suffix of ['js', 'json', 'wxml', 'wxss']) {
    write('lab.' + suffix, fs.readFileSync(path.join(__dirname, 'audio-lab', 'lab.' + suffix)));
  }
  const { whole, clips } = fixtures();
  write('whole.wav', whole);
  clips.forEach((clip, i) => write('clip-' + i + '.wav', clip));
  return project;
}

// External controls are a separate read-only preflight. Never copy them, their
// filenames or their transcript into the simulator project or start a server.
async function preflight({ chapter, source, clips }) {
  if (![chapter, source, clips].every(Boolean)) throw Error('需同时提供 --chapter、--source 和 --clips');
  const data = JSON.parse(fs.readFileSync(chapter, 'utf8'));
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(source)) hash.update(chunk);
  if (hash.digest('hex') !== data.sentenceSource?.sha256) throw Error('整段音频摘要与清单不符');
  if (!Number.isFinite(data.chapterDuration) || data.chapterDuration <= 0) throw Error('章节时长无效');
  const seen = new Set();
  let available = 0, controls = 0, referenceMs = 0;
  for (const { id, duration, sourceTiming: t, padding: p } of data.sentences) {
    if (duration === null) continue;
    if (typeof id !== 'string' || !/^[a-z0-9_-]+$/i.test(id) || seen.has(id.toLowerCase())) throw Error('对照句标识无效');
    seen.add(id.toLowerCase());
    const expected = t?.end - t?.start + p?.leadingSilence + p?.trailingSilence;
    if (t?.timebase !== 'chapter_seconds' || ![t.start, t.end, duration].every(Number.isFinite)
        || p?.method !== 'digital_silence'
        || t.start < 0 || t.end - t.start < 0.001 - 1e-9 || t.end > data.chapterDuration + 0.001
        || ![p.leadingSilence, p.trailingSilence].every(n => Number.isFinite(n) && n >= 0.2 && n <= 0.5)
        || expected > 120 || Math.abs(duration - expected) > 0.001 + 1e-9) {
      throw Error('对照句时长或时间区间无效');
    }
    available++;
    const stat = fs.lstatSync(path.join(clips, id + '.mp3'), { throwIfNoEntry: false });
    if (stat?.isFile() && stat.size > 0) {
      controls++;
      referenceMs += Math.round(duration * 1000);
    }
  }
  return { available, controls, missing: available - controls, referenceMs };
}

module.exports = { cases, padMs, fixtures, generate, preflight };
if (require.main === module) {
  const { values } = parseArgs({ options: {
    'local-app': { type: 'boolean' }, chapter: { type: 'string' }, source: { type: 'string' }, clips: { type: 'string' }
  } });
  if (!Object.keys(values).length || values['local-app']) {
    if (Object.keys(values).length > 1) throw Error('合成音试验不可指定外部文件');
    console.log(generate(values['local-app']));
  }
  else preflight(values).then(result => {
    console.log(JSON.stringify(result));
    if (!result.controls) process.exitCode = 1;
  }).catch(error => {
    console.error(error.code || (error instanceof SyntaxError ? '清单解析失败' : error.message));
    process.exitCode = 1;
  });
}
