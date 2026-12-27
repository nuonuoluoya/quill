const speeds = [0.75, 1, 1.25, 1.5];
const rounded = value => Number.isFinite(value) ? Math.round(value) : '—';

Page({
  data: { names: [], index: 1, speeds, speed: 1, rows: [], status: '准备就绪', paused: false, running: false },
  onLoad() {
    this.samples = getApp().cases;
    this.pad = getApp().padMs;
    this.history = [];
    this.setData({ names: this.samples.map(c => c.name) });
  },
  onHide() { this.stop(); },
  onUnload() { this.cancel(); },
  choose(e) { this.setData({ index: Number(e.detail.value) }); },
  setSpeed(e) { this.setData({ speed: Number(e.currentTarget.dataset.v) }); },
  play(e) {
    this.run([{ mode: e.currentTarget.dataset.mode, index: this.data.index, speed: this.data.speed, action: 'single' }]);
  },
  suite() {
    const plan = [];
    for (const mode of ['seek', 'clip']) {
      for (const speed of speeds) {
        this.samples.forEach((_, index) => plan.push({ mode, speed, index, action: 'single' }));
      }
      for (const action of ['resume', 'switch', 'loop', 'continuous']) {
        plan.push({ mode, speed: 1, index: 2, action });
      }
    }
    this.run(plan);
  },
  run(plan) {
    this.cancel();
    this.history = [];
    this.plan = plan;
    this.setData({ running: true, rows: [] });
    this.next();
  },
  results() { return this.history; },
  next() {
    const item = this.plan.shift();
    if (!item) {
      this.setData({ running: false, paused: false, status: '已结束 · ' + this.history.length + ' 条事件记录' });
      return;
    }
    const { mode, index, speed, action } = item;
    const { from, to } = this.samples[index];
    const seek = mode === 'seek';
    const start = seek ? from : 0;
    const end = seek ? to : to - from + 2 * this.pad;
    const started = Date.now();
    const audio = wx.createInnerAudioContext();
    const sample = { ...item, start, end, playMs: null, startErrorMs: null, endErrorMs: null };
    const current = () => this.audio === audio;
    this.audio = audio;
    this.setData({ paused: false, status: (seek ? '整段' : '片段') + ' · ' + this.samples[index].name + ' · ' + speed + '× · ' + action });
    let phase = 'loading';
    const position = () => Number.isFinite(audio.currentTime) ? Math.round(audio.currentTime * 1000) : null;
    const finish = reason => {
      if (!current()) return;
      sample.reason = reason;
      sample.elapsedMs = Date.now() - started;
      const finalMs = position();
      // Some players reset to zero on ended. Do not invent an exact boundary.
      if ((reason === 'paused-at-end' || reason === 'ended') && finalMs > 0) sample.endErrorMs = finalMs - end;
      this.cancel();
      this.history.push(sample);
      const rows = this.history.map((r, serial) => ({
        serial, label: (r.mode === 'seek' ? '整' : '片') + (r.index + 1) + ' · ' + r.speed + '×',
        play: rounded(r.playMs), start: rounded(r.startErrorMs), end: rounded(r.endErrorMs)
      }));
      this.setData({ rows: rows.slice(-8).reverse() });
      if ((action === 'loop' || action === 'continuous') && ['paused-at-end', 'ended'].includes(reason)) {
        this.plan.unshift({ mode, speed, action: action + '-next', index: action === 'loop' ? index : index + 1 });
      }
      this.next();
    };
    const begin = () => {
      const actual = position();
      if (actual !== null) sample.startErrorMs = actual - start;
      if (actual === null || Math.abs(actual - start) > 150) return finish('seek-outside-window');
      phase = 'starting';
      audio.play();
    };
    const checkEnd = () => {
      if (!current() || phase !== 'playing' || !seek) return;
      const actual = position();
      if (actual === null || actual < end) return;
      sample.stopRequestErrorMs = actual - end;
      phase = 'stopping';
      audio.pause();
    };
    audio.autoplay = false;
    audio.loop = false;
    audio.playbackRate = speed;
    audio.volume = 0.25;
    audio.onCanplay(() => {
      if (!current() || phase !== 'loading') return;
      if (!start) return begin();
      phase = 'seeking';
      audio.seek(start / 1000);
    });
    audio.onSeeked(() => {
      if (current() && phase === 'seeking') begin();
    });
    audio.onPlay(() => {
      if (!current() || phase !== 'starting') return;
      phase = 'playing';
      if (sample.playMs === null) {
        sample.playMs = Date.now() - started;
        sample.reportedSpeed = audio.playbackRate;
        if (action === 'resume') this.actionTimer = setTimeout(() => {
          if (current() && phase === 'playing') this.toggle();
        }, 150);
      } else sample.resumed = true;
      this.setData({ paused: false });
      checkEnd();
    });
    audio.onTimeUpdate(checkEnd);
    audio.onPause(() => {
      if (!current()) return;
      if (phase === 'stopping') return finish('paused-at-end');
      if (phase !== 'pausing') return;
      phase = 'paused';
      this.setData({ paused: true });
      if (action === 'resume') this.actionTimer = setTimeout(() => {
        if (current() && phase === 'paused') this.toggle();
      }, 180);
    });
    this.control = () => {
      if (phase === 'playing') { phase = 'pausing'; audio.pause(); }
      else if (phase === 'paused') { phase = 'starting'; audio.play(); }
    };
    audio.onEnded(() => finish('ended'));
    audio.onError(e => finish('error-' + e.errCode));
    this.timeout = setTimeout(() => finish('timeout-' + phase), 5000);
    if (seek) this.poll = setInterval(checkEnd, 15);
    if (action === 'switch') this.actionTimer = setTimeout(() => {
      if (!current()) return;
      this.plan.unshift({ mode, speed, index: 1, action: 'switch-next' });
      finish('cancelled');
    }, 35);
    audio.src = seek ? '/whole.wav' : '/clip-' + index + '.wav';
  },
  toggle() { if (this.control) this.control(); },
  cancel() {
    clearInterval(this.poll);
    clearTimeout(this.actionTimer);
    clearTimeout(this.timeout);
    const old = this.audio;
    this.audio = null;
    this.control = null;
    if (old) { old.stop(); old.destroy(); }
  },
  stop() {
    this.cancel();
    this.plan = [];
    this.setData({ paused: false, running: false, status: '已停止' });
  }
});
