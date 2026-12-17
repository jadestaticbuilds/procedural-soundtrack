/*
 * Procedural Soundtrack Engine — Stage 1 (Dec 14, 2026)
 * Dependency-free WebAudio liquid drum & bass generator.
 * No samples, no network. Same seed = same track, including the noise
 * buffer and every hat/snare noise offset (determinism fix, Dec 16, 2026):
 * all render-time randomness is derived from the seed via separate
 * mulberry32 streams, so progression/motif/swing streams are untouched and
 * existing seeds keep their exact musical structure. The only remaining
 * Math.random picks a seed when the caller supplies none.
 *
 * Embed in a game:
 *   <script src="engine.js"></script>
 *   const music = new ProceduralSoundtrack.Engine({ seed: 1234 });
 *   music.start();            // call from a user gesture
 *   music.setIntensity(0.7);  // 0..1, drive from gameplay
 */
(function (global) {
  'use strict';

  /* ---------------- Pure functions (node-testable) ---------------- */

  // mulberry32 seeded RNG -> function returning [0,1)
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashSeed(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // Deterministic noise for hats/snare. The buffer stream reuses the seed
  // derivation the WAV renderer already used (seed ^ 0x51ab), so live
  // playback now matches the exported WAV noise for a given seed.
  function noiseSamples(seed, len) {
    var rng = mulberry32((seed ^ 0x51ab) >>> 0);
    var out = new Float32Array(len);
    for (var i = 0; i < len; i++) out[i] = rng() * 2 - 1;
    return out;
  }

  // Deterministic start offset (seconds, [0, 0.5)) into the 1s noise buffer
  // for one hat/snare hit, derived purely from (seed, bar, step, voice) —
  // voice: 0 closed hat, 1 open hat, 2 snare. Pure function of position in
  // the 32-bar loop, so live playback, every loop repeat, and the offline
  // WAV render all slice the noise identically regardless of start time.
  function noiseOffset(seed, bar, step, voice) {
    var h = (seed ^ 0x6e6f6973) >>> 0; // 'nois'
    h = Math.imul(h ^ (bar + 1), 0x9e3779b1); h ^= h >>> 13;
    h = Math.imul(h ^ (step + 1), 0x85ebca6b); h ^= h >>> 13;
    h = Math.imul(h ^ (voice + 1), 0xc2b2ae35); h ^= h >>> 16;
    return mulberry32(h >>> 0)() * 0.5;
  }

  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  // Liquid DnB progressions in natural minor (scale degrees, 0-based roots).
  // Each chord: { degree, quality } quality: 'm7' | 'm9' | 'maj7' | 'maj9' | '7'
  var PROGRESSION_TEMPLATES = [
    [{ d: 0, q: 'm9' }, { d: 5, q: 'maj7' }, { d: 2, q: 'maj7' }, { d: 6, q: '7' }],   // i - VI - III - VII
    [{ d: 0, q: 'm7' }, { d: 3, q: 'm9' }, { d: 5, q: 'maj9' }, { d: 4, q: '7' }],     // i - iv - VI - V
    [{ d: 0, q: 'm9' }, { d: 6, q: 'maj7' }, { d: 5, q: 'maj7' }, { d: 6, q: '7' }],   // i - VII - VI - VII
    [{ d: 0, q: 'm7' }, { d: 2, q: 'maj9' }, { d: 5, q: 'maj7' }, { d: 3, q: 'm7' }],   // i - III - VI - iv
    [{ d: 0, q: 'm9' }, { d: 0, q: 'm9' }, { d: 5, q: 'maj9' }, { d: 6, q: '7' }]      // i - i - VI - VII
  ];
  var MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];
  var CHORD_INTERVALS = {
    m7: [0, 3, 7, 10], m9: [0, 3, 7, 10, 14],
    maj7: [0, 4, 7, 11], maj9: [0, 4, 7, 11, 14],
    '7': [0, 4, 7, 10]
  };

  // rootMidi: tonic (e.g. 45 = A2). Returns 4 chords, each
  // { root, bass, notes:[midi...], quality, degree } with smooth voice leading.
  function generateProgression(seed, rootMidi) {
    var rng = mulberry32(seed);
    var tpl = PROGRESSION_TEMPLATES[Math.floor(rng() * PROGRESSION_TEMPLATES.length)];
    var chords = [];
    var prevTop = null;
    for (var i = 0; i < tpl.length; i++) {
      var root = rootMidi + MINOR_SCALE[tpl[i].d];
      var iv = CHORD_INTERVALS[tpl[i].q];
      // voicing: rootless-ish keys voicing above the bass, drop the 5th sometimes
      var notes = [];
      for (var j = 1; j < iv.length; j++) notes.push(root + 12 + iv[j]);
      // voice leading: nudge whole voicing by octave toward previous top note
      if (prevTop !== null) {
        while (notes[notes.length - 1] - prevTop > 7) notes = notes.map(function (n) { return n - 12; });
        while (prevTop - notes[notes.length - 1] > 7) notes = notes.map(function (n) { return n + 12; });
      }
      prevTop = notes[notes.length - 1];
      chords.push({ root: root, bass: root - 12, notes: notes, quality: tpl[i].q, degree: tpl[i].d });
    }
    return chords;
  }

  // Arrangement: 32-bar loop. Section per bar.
  var SECTIONS = ['intro', 'build', 'drop', 'drop', 'breakdown', 'build', 'drop', 'drop'];
  function sectionForBar(bar) {
    return SECTIONS[Math.floor(bar / 4) % SECTIONS.length];
  }
  var SECTION_ENERGY = { intro: 0.25, build: 0.55, drop: 1.0, breakdown: 0.35 };

  // Scheduler math
  function secondsPerBeat(bpm) { return 60 / bpm; }
  function barDuration(bpm, beatsPerBar) { return secondsPerBeat(bpm) * (beatsPerBar || 4); }
  function stepDuration(bpm) { return secondsPerBeat(bpm) / 4; } // 16th note
  function stepTime(barStart, step, bpm, swing) {
    var t = barStart + step * stepDuration(bpm);
    if (step % 2 === 1) t += stepDuration(bpm) * (swing || 0);
    return t;
  }

  // Parse ?seed=&bpm=&key=&intensity= (key = root MIDI). Returns {} fields only when valid.
  function parseParams(search) {
    var out = {};
    var q = new URLSearchParams(search || '');
    var seed = parseInt(q.get('seed'), 10);
    if (isFinite(seed) && seed >= 0) out.seed = seed >>> 0;
    var bpm = parseFloat(q.get('bpm'));
    if (isFinite(bpm) && bpm >= 60 && bpm <= 220) out.bpm = bpm;
    var key = parseInt(q.get('key'), 10);
    if (isFinite(key) && key >= 24 && key <= 72) out.keyRoot = key;
    var inten = parseFloat(q.get('intensity'));
    if (isFinite(inten)) out.intensity = Math.max(0, Math.min(1, inten > 1 ? inten / 100 : inten));
    return out;
  }

  // 16-bit PCM WAV encode. channels: array of Float32Array (1 or 2). Returns Uint8Array.
  function encodeWav(channels, sampleRate) {
    var nCh = channels.length, len = channels[0].length;
    var bytes = 44 + len * nCh * 2;
    var buf = new ArrayBuffer(bytes), v = new DataView(buf);
    function wstr(off, str) { for (var i = 0; i < str.length; i++) v.setUint8(off + i, str.charCodeAt(i)); }
    wstr(0, 'RIFF'); v.setUint32(4, bytes - 8, true); wstr(8, 'WAVE');
    wstr(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, nCh, true); v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * nCh * 2, true); v.setUint16(32, nCh * 2, true);
    v.setUint16(34, 16, true); wstr(36, 'data'); v.setUint32(40, len * nCh * 2, true);
    var off = 44;
    for (var i = 0; i < len; i++) {
      for (var c = 0; c < nCh; c++) {
        var x = Math.max(-1, Math.min(1, channels[c][i]));
        v.setInt16(off, x < 0 ? x * 0x8000 : x * 0x7FFF, true); off += 2;
      }
    }
    return new Uint8Array(buf);
  }

  /* ---------------- Audio engine ---------------- */

  function Engine(opts) {
    opts = opts || {};
    // No seed supplied -> pick one at random; from then on the seed alone
    // determines the track. Supply a seed for a reproducible track.
    this.seed = (opts.seed != null ? opts.seed : Math.floor(Math.random() * 1e9)) >>> 0;
    this.bpm = opts.bpm || 174;
    this.keyRoot = opts.keyRoot != null ? opts.keyRoot : 45; // A minor default
    this.intensity = opts.intensity != null ? opts.intensity : 0.7;
    this.volume = opts.volume != null ? opts.volume : 0.8;
    this.muted = false;
    this.playing = false;
    this.bar = 0;
    this.onSection = opts.onSection || null;
    this._timer = null;
    this._nextBarTime = 0;
    this._ctx = null;
    this._buildTrack();
  }

  Engine.prototype._buildTrack = function () {
    this.progression = generateProgression(this.seed, this.keyRoot);
    var rng = mulberry32(this.seed ^ 0x9e3779b9);
    // per-bar melodic motif seeds + drum variation flags, fixed for the track
    this._barSeeds = [];
    for (var i = 0; i < 32; i++) this._barSeeds.push(Math.floor(rng() * 1e9));
    this.swing = 0.08 + rng() * 0.08; // gentle shuffle
  };

  Engine.prototype._ensureCtx = function () {
    if (this._ctx) return;
    var AC = global.AudioContext || global.webkitAudioContext;
    var ctx = this._ctx = new AC();
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    // gentle glue: compressor -> destination
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 4;
    this.master.connect(comp); comp.connect(ctx.destination);
    // feedback delay for bells/keys space
    this.delay = ctx.createDelay(1);
    this.delay.delayTime.value = secondsPerBeat(this.bpm) * 0.75;
    var fb = ctx.createGain(); fb.gain.value = 0.32;
    var dFilter = ctx.createBiquadFilter(); dFilter.type = 'lowpass'; dFilter.frequency.value = 3200;
    this.delay.connect(dFilter); dFilter.connect(fb); fb.connect(this.delay);
    var dOut = ctx.createGain(); dOut.gain.value = 0.35;
    this.delay.connect(dOut); dOut.connect(this.master);
    // noise buffer for hats/snare (seeded: same seed, same noise)
    this._noise = this._makeNoise(ctx);
    var self = this;
    document.addEventListener('visibilitychange', function () {
      if (!self.playing) return;
      if (document.hidden) { self._suspend(); } else { self._resume(); }
    });
  };

  // 1s seeded noise buffer on the given context (live or offline).
  Engine.prototype._makeNoise = function (ctx) {
    var len = ctx.sampleRate * 1;
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    buf.getChannelData(0).set(noiseSamples(this.seed, len));
    return buf;
  };

  Engine.prototype._suspend = function () {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    if (this._ctx && this._ctx.state === 'running') this._ctx.suspend();
  };
  Engine.prototype._resume = function () {
    if (!this._ctx) return;
    var self = this;
    this._ctx.resume().then(function () {
      self._nextBarTime = self._ctx.currentTime + 0.06;
      self._startScheduler();
    });
  };

  Engine.prototype.start = function () {
    this._ensureCtx();
    if (this.playing) return;
    this.playing = true;
    var self = this;
    this._ctx.resume().then(function () {
      self._nextBarTime = self._ctx.currentTime + 0.06;
      self._startScheduler();
    });
  };
  Engine.prototype.stop = function () {
    this.playing = false;
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    if (this._ctx && this._ctx.state === 'running') this._ctx.suspend();
  };
  Engine.prototype.pause = Engine.prototype.stop;

  Engine.prototype._startScheduler = function () {
    if (this._timer) return;
    var self = this;
    this._timer = setInterval(function () {
      if (!self.playing) return;
      while (self._nextBarTime < self._ctx.currentTime + 0.25) {
        self._scheduleBar(self.bar, self._nextBarTime);
        self._nextBarTime += barDuration(self.bpm);
        self.bar = (self.bar + 1) % 32;
      }
    }, 60);
  };

  Engine.prototype.setIntensity = function (v) {
    this.intensity = Math.max(0, Math.min(1, v));
  };
  Engine.prototype.setVolume = function (v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master && !this.muted) this.master.gain.value = this.volume;
  };
  Engine.prototype.setMuted = function (m) {
    this.muted = !!m;
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volume;
  };
  Engine.prototype.setSeed = function (seed) {
    this.seed = seed >>> 0; this.bar = 0; this._buildTrack();
    // keep the live noise buffer in step with the new seed
    if (this._ctx && !this._offline) this._noise = this._makeNoise(this._ctx);
  };
  Engine.prototype.setBpm = function (bpm) {
    this.bpm = bpm;
    if (this.delay) this.delay.delayTime.value = secondsPerBeat(bpm) * 0.75;
  };
  Engine.prototype.setKey = function (rootMidi) {
    this.keyRoot = rootMidi; this._buildTrack();
  };

  // Render one full 32-bar loop offline -> Promise<Uint8Array WAV bytes>.
  Engine.prototype.renderLoopWav = function () {
    var self = this;
    var OAC = global.OfflineAudioContext || global.webkitOfflineAudioContext;
    if (!OAC) return Promise.reject(new Error('OfflineAudioContext not supported'));
    var sr = 44100;
    var dur = barDuration(this.bpm) * 32 + 1.5; // tail for delay/bells
    var ctx = new OAC(2, Math.ceil(sr * dur), sr);
    // swap live graph for offline graph, restore after scheduling
    var saved = { ctx: this._ctx, master: this.master, delay: this.delay, noise: this._noise };
    this._ctx = ctx; this._offline = true;
    this.master = ctx.createGain(); this.master.gain.value = this.muted ? 0 : this.volume;
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 4;
    this.master.connect(comp); comp.connect(ctx.destination);
    this.delay = ctx.createDelay(1);
    this.delay.delayTime.value = secondsPerBeat(this.bpm) * 0.75;
    var fb = ctx.createGain(); fb.gain.value = 0.32;
    var dFilter = ctx.createBiquadFilter(); dFilter.type = 'lowpass'; dFilter.frequency.value = 3200;
    this.delay.connect(dFilter); dFilter.connect(fb); fb.connect(this.delay);
    var dOut = ctx.createGain(); dOut.gain.value = 0.35;
    this.delay.connect(dOut); dOut.connect(this.master);
    this._noise = this._makeNoise(ctx);
    try {
      for (var bar = 0; bar < 32; bar++) {
        this._scheduleBar(bar, 0.05 + bar * barDuration(this.bpm));
      }
    } finally {
      this._ctx = saved.ctx; this.master = saved.master;
      this.delay = saved.delay; this._noise = saved.noise; this._offline = false;
    }
    return ctx.startRendering().then(function (buf) {
      return encodeWav([buf.getChannelData(0), buf.getChannelData(1)], buf.sampleRate);
    });
  };

  /* ---- voices ---- */

  Engine.prototype._kick = function (t, vel) {
    var ctx = this._ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(46, t + 0.11);
    g.gain.setValueAtTime(vel, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + 0.26);
  };
  Engine.prototype._hat = function (t, vel, open, offset) {
    var ctx = this._ctx, s = ctx.createBufferSource(); s.buffer = this._noise;
    var f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7800;
    var g = ctx.createGain();
    var dur = open ? 0.28 : 0.045;
    g.gain.setValueAtTime(vel, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(this.master);
    s.start(t, offset != null ? offset : noiseOffset(this.seed, 0, 0, open ? 1 : 0));
    s.stop(t + dur + 0.02);
  };
  Engine.prototype._snare = function (t, vel, offset) {
    var ctx = this._ctx, s = ctx.createBufferSource(); s.buffer = this._noise;
    var f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1900; f.Q.value = 0.7;
    var g = ctx.createGain();
    g.gain.setValueAtTime(vel, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    s.connect(f); f.connect(g); g.connect(this.master);
    var o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 196;
    var og = ctx.createGain();
    og.gain.setValueAtTime(vel * 0.5, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    o.connect(og); og.connect(this.master);
    s.start(t, offset != null ? offset : noiseOffset(this.seed, 0, 0, 2));
    s.stop(t + 0.2);
    o.start(t); o.stop(t + 0.1);
  };
  Engine.prototype._sub = function (t, midi, dur, vel) {
    var ctx = this._ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = midiToFreq(midi);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel, t + 0.015);
    g.gain.setValueAtTime(vel, t + Math.max(0.02, dur - 0.06));
    g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  };
  // Rhodes-ish: triangle + FM tine, tremolo
  Engine.prototype._keys = function (t, midi, dur, vel) {
    var ctx = this._ctx;
    var car = ctx.createOscillator(); car.type = 'triangle';
    car.frequency.value = midiToFreq(midi);
    var mod = ctx.createOscillator(); mod.type = 'sine';
    mod.frequency.value = midiToFreq(midi) * 14;
    var modG = ctx.createGain();
    modG.gain.setValueAtTime(vel * 900, t);
    modG.gain.exponentialRampToValueAtTime(1, t + 0.25);
    mod.connect(modG); modG.connect(car.frequency);
    var g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel, t + 0.008);
    g.gain.exponentialRampToValueAtTime(vel * 0.35, t + 0.4);
    g.gain.setTargetAtTime(0, t + dur - 0.15, 0.12);
    var trem = ctx.createOscillator(); trem.frequency.value = 4.6;
    var tremG = ctx.createGain(); tremG.gain.value = vel * 0.18;
    trem.connect(tremG); tremG.connect(g.gain);
    car.connect(g); g.connect(this.master);
    var send = ctx.createGain(); send.gain.value = 0.25;
    g.connect(send); send.connect(this.delay);
    car.start(t); mod.start(t); trem.start(t);
    var stop = t + dur + 0.6;
    car.stop(stop); mod.stop(stop); trem.stop(stop);
  };
  Engine.prototype._pad = function (t, notes, dur, vel) {
    var ctx = this._ctx;
    for (var i = 0; i < notes.length; i++) {
      for (var d = -1; d <= 1; d += 2) {
        var o = ctx.createOscillator(); o.type = 'sawtooth';
        o.frequency.value = midiToFreq(notes[i] + 12);
        o.detune.value = d * 7;
        var f = ctx.createBiquadFilter(); f.type = 'lowpass';
        f.frequency.setValueAtTime(500, t);
        f.frequency.linearRampToValueAtTime(1100, t + dur * 0.6);
        f.frequency.linearRampToValueAtTime(500, t + dur);
        var g = ctx.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(vel, t + dur * 0.35);
        g.gain.linearRampToValueAtTime(0, t + dur);
        o.connect(f); f.connect(g); g.connect(this.master);
        o.start(t); o.stop(t + dur + 0.05);
      }
    }
  };
  Engine.prototype._bell = function (t, midi, vel) {
    var ctx = this._ctx;
    var ratios = [1, 2.76, 5.4], gains = [1, 0.4, 0.12];
    var out = ctx.createGain(); out.gain.value = vel;
    out.connect(this.master);
    var send = ctx.createGain(); send.gain.value = 0.6;
    out.connect(send); send.connect(this.delay);
    for (var i = 0; i < ratios.length; i++) {
      var o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.value = midiToFreq(midi) * ratios[i];
      var g = ctx.createGain();
      g.gain.setValueAtTime(gains[i], t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 1.4 / (i + 1));
      o.connect(g); g.connect(out);
      o.start(t); o.stop(t + 1.5);
    }
  };

  /* ---- arrangement ---- */

  Engine.prototype._scheduleBar = function (bar, t0) {
    var section = sectionForBar(bar);
    var energy = SECTION_ENERGY[section] * (0.35 + 0.65 * this.intensity);
    var chord = this.progression[bar % 4];
    var rng = mulberry32(this._barSeeds[bar]);
    var beat = secondsPerBeat(this.bpm), barDur = barDuration(this.bpm);
    var self = this;
    if (this.onSection && !this._offline && bar % 4 === 0) {
      var delayMs = Math.max(0, (t0 - this._ctx.currentTime) * 1000);
      setTimeout(function () { if (self.onSection) self.onSection(section, bar); }, delayMs);
    }

    // Pad: always, the liquid bed
    this._pad(t0, chord.notes, barDur, 0.016 + 0.02 * energy);

    // Keys: stab on 1 and the "and of 2" / syncopated, sparser when calm
    var stabSteps = energy > 0.5 ? [0, 7, 10] : [0, 10];
    for (var s = 0; s < stabSteps.length; s++) {
      if (s > 0 && rng() < 0.25) continue;
      var kt = stepTime(t0, stabSteps[s], this.bpm, this.swing);
      for (var n = 0; n < chord.notes.length; n++) {
        this._keys(kt, chord.notes[n], beat * 1.6, 0.05 + 0.05 * energy);
      }
    }

    // Sub bass: long root, pickup note into next bar at higher energy
    if (energy > 0.2) {
      this._sub(t0, chord.bass, barDur * 0.92, 0.16 + 0.14 * energy);
      if (energy > 0.6 && rng() < 0.7) {
        var next = this.progression[(bar + 1) % 4];
        this._sub(stepTime(t0, 14, this.bpm, this.swing), next.bass + 12, beat * 0.45, 0.10);
      }
    }

    // Drums
    if (section !== 'intro' || energy > 0.45) {
      this._kick(t0, 0.5 + 0.4 * energy);
      this._kick(stepTime(t0, 10, this.bpm, this.swing), 0.42 + 0.35 * energy); // DnB two-step
      if (energy > 0.75 && rng() < 0.5) {
        this._kick(stepTime(t0, 7, this.bpm, this.swing), 0.3); // ghost kick
      }
    }
    if (section === 'drop' || section === 'build' || energy > 0.55) {
      this._snare(t0 + beat, 0.30 + 0.25 * energy, noiseOffset(this.seed, bar, 4, 2));       // beat 2
      this._snare(t0 + beat * 3, 0.30 + 0.25 * energy, noiseOffset(this.seed, bar, 12, 2));   // beat 4
      if (energy > 0.6) { // ghost snares
        if (rng() < 0.6) this._snare(stepTime(t0, 15, this.bpm, this.swing), 0.08, noiseOffset(this.seed, bar, 15, 2));
        if (rng() < 0.4) this._snare(stepTime(t0, 3, this.bpm, this.swing), 0.06, noiseOffset(this.seed, bar, 3, 2));
      }
    }
    // Hats: 8ths baseline, 16ths + open hat as energy rises
    var hatEvery = energy > 0.55 ? 1 : 2;
    for (var h = 0; h < 16; h += hatEvery) {
      var accent = h % 4 === 2 ? 1 : 0.55;
      this._hat(stepTime(t0, h, this.bpm, this.swing),
        (0.05 + 0.09 * energy) * accent * (0.8 + rng() * 0.4), false,
        noiseOffset(this.seed, bar, h, 0));
    }
    if (energy > 0.65) this._hat(stepTime(t0, 14, this.bpm, this.swing), 0.10, true,
      noiseOffset(this.seed, bar, 14, 1));

    // Icy bells: sparse motif from chord tones, seeded per bar
    if (energy > 0.3) {
      var bellCount = energy > 0.7 ? 3 : 2;
      for (var b = 0; b < bellCount; b++) {
        if (rng() < 0.3) continue;
        var step = [0, 3, 6, 8, 11, 14][Math.floor(rng() * 6)];
        var note = chord.notes[Math.floor(rng() * chord.notes.length)] + 24;
        this._bell(stepTime(t0, step, this.bpm, this.swing), note, 0.05 + 0.05 * energy);
      }
    }
  };

  var api = {
    Engine: Engine,
    mulberry32: mulberry32,
    hashSeed: hashSeed,
    generateProgression: generateProgression,
    sectionForBar: sectionForBar,
    secondsPerBeat: secondsPerBeat,
    barDuration: barDuration,
    stepDuration: stepDuration,
    stepTime: stepTime,
    midiToFreq: midiToFreq,
    NOTE_NAMES: NOTE_NAMES,
    parseParams: parseParams,
    encodeWav: encodeWav,
    noiseSamples: noiseSamples,
    noiseOffset: noiseOffset
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.ProceduralSoundtrack = api;
})(typeof window !== 'undefined' ? window : globalThis);
