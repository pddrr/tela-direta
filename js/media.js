// Vídeo e som direto entre o transmissor e cada espectador (WebRTC).
(function (global) {
  'use strict';

  const supportsCodecChoice = 'setCodecPreferences' in RTCRtpTransceiver.prototype;

  function editFmtp(sdp, codecs, params) {
    const lines = sdp.split('\r\n');
    const pts = lines.map((l) => /^a=rtpmap:(\d+) ([\w-]+)\//.exec(l)).filter((m) => m && codecs.includes(m[2].toLowerCase())).map((m) => m[1]);
    for (const pt of pts) {
      const extra = Object.entries(params).map(([k, v]) => `${k}=${v}`).join(';');
      const i = lines.findIndex((l) => l.startsWith(`a=fmtp:${pt} `));
      if (i >= 0) {
        const kept = lines[i].slice(`a=fmtp:${pt} `.length).split(';').filter((p) => !(p.split('=')[0].trim() in params));
        lines[i] = `a=fmtp:${pt} ${[...kept, extra].filter(Boolean).join(';')}`;
      } else {
        const at = lines.findIndex((l) => l.startsWith(`a=rtpmap:${pt} `));
        lines.splice(at + 1, 0, `a=fmtp:${pt} ${extra}`);
      }
    }
    return lines.join('\r\n');
  }

  // Descobre quais formatos a placa de vídeo codifica (o H.264 aparece em várias versões, nem todas aceleradas).
  const codecKey = (c) => `${c.mimeType};${c.sdpFmtpLine || ''}`;
  const accelerated = new Set();
  const codecsReady = (async () => {
    const caps = RTCRtpSender.getCapabilities && RTCRtpSender.getCapabilities('video');
    if (!caps || !navigator.mediaCapabilities) return;
    await Promise.all(caps.codecs.map(async (c) => {
      try {
        const r = await navigator.mediaCapabilities.encodingInfo({ type: 'webrtc',
          video: { contentType: codecKey(c).replace(/;$/, ''), width: 1920, height: 1080, bitrate: 15e6, framerate: 60 } });
        if (r.supported && r.powerEfficient) accelerated.add(codecKey(c));
      } catch (_) { /* rtx, red etc. */ }
    }));
  })();

  function codecOrder(kindChoice) {
    const caps = RTCRtpSender.getCapabilities('video');
    if (!caps) return [];
    const wanted = kindChoice === 'auto' ? ['H264', 'VP9', 'AV1', 'VP8'] : [kindChoice, 'H264', 'VP9', 'VP8', 'AV1'];
    const name = (c) => c.mimeType.split('/')[1].toUpperCase();
    const h264Level = (c) => parseInt((/profile-level-id=(\w{6})/.exec(c.sdpFmtpLine || '') || [])[1] || '0', 16) & 0xff;
    const rank = (c) => {
      const i = wanted.indexOf(name(c));
      if (i < 0) return 1000;
      // Primeiro o que a placa faz; entre versões do H.264, a que aceita resoluções maiores.
      const software = accelerated.has(codecKey(c)) ? 0 : 1;
      const first = kindChoice === 'auto' ? software * 10 + i : i * 10 + software;
      // H.264 de nível baixo faz a placa reduzir tudo para 720p: só em último caso.
      const small = name(c) === 'H264' && h264Level(c) < 40 ? (kindChoice === 'auto' ? 15 : 0.5) : 0;
      return first + small - h264Level(c) / 1000;
    };
    return [...caps.codecs].sort((a, b) => rank(a) - rank(b));
  }

  async function readStats(pc, prev) {
    const report = await pc.getStats();
    const o = { at: performance.now() };
    let pair; let video; let remote; const byId = {};
    report.forEach((r) => {
      byId[r.id] = r;
      if (r.type === 'transport' && r.selectedCandidatePairId) o.pairId = r.selectedCandidatePairId;
      if ((r.type === 'outbound-rtp' || r.type === 'inbound-rtp') && r.kind === 'video') video = r;
      if (r.type === 'media-source' && r.kind === 'audio') o.audioEnergy = r.totalAudioEnergy;
      if (r.type === 'media-source' && r.kind === 'video') { o.sourceFps = r.framesPerSecond; if (r.width && r.height) o.source = { width: r.width, height: r.height }; }
      if (r.type === 'remote-inbound-rtp' && r.kind === 'video') remote = r;
    });
    pair = byId[o.pairId];
    if (!pair) report.forEach((r) => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r; });
    if (pair) {
      o.rtt = (pair.currentRoundTripTime || 0) * 1000;
      o.available = pair.availableOutgoingBitrate || null;
      const types = [byId[pair.localCandidateId], byId[pair.remoteCandidateId]].map((c) => c && c.candidateType);
      o.relay = types.includes('relay');
    }
    if (video) {
      o.width = video.frameWidth; o.height = video.frameHeight; o.fps = Math.round(video.framesPerSecond || 0);
      o.bytes = video.type === 'outbound-rtp' ? video.bytesSent : video.bytesReceived;
      o.limitation = video.qualityLimitationReason || 'none';
      const codec = byId[video.codecId];
      o.codec = codec ? codec.mimeType.split('/')[1] : '';
      if (prev && prev.bytes != null && o.bytes >= prev.bytes) o.bitrate = ((o.bytes - prev.bytes) * 8000) / (o.at - prev.at);
      if (video.type === 'outbound-rtp') {
        o.encoder = video.encoderImplementation; o.hardware = video.powerEfficientEncoder;
        o.encoded = video.framesEncoded; o.encodeTime = video.totalEncodeTime;
        if (prev && o.encoded > prev.encoded) o.encodeMs = ((o.encodeTime - prev.encodeTime) * 1000) / (o.encoded - prev.encoded);
      }
      if (video.type === 'inbound-rtp') {
        o.lost = video.packetsLost; o.received = video.packetsReceived;
        o.jbDelay = video.jitterBufferDelay; o.jbCount = video.jitterBufferEmittedCount;
        if (prev && prev.received != null) {
          const l = Math.max(0, o.lost - prev.lost); const r = o.received - prev.received;
          o.loss = l + r > 0 ? l / (l + r) : 0;
          const n = o.jbCount - prev.jbCount;
          o.buffer = n > 0 ? ((o.jbDelay - prev.jbDelay) / n) * 1000 : prev.buffer;
        }
      }
    }
    if (remote) o.loss = remote.fractionLost || 0;
    return o;
  }

  // ---------- Transmissor ----------
  class Broadcaster {
    constructor(room, stream, settings, iceServers) {
      this.room = room; this.stream = stream; this.settings = settings; this.iceServers = iceServers;
      this.viewers = new Map();
      this.onSignal = (e) => this.receive(e.detail.from, e.detail.data);
      this.onState = () => this.sync();
      room.addEventListener('signal', this.onSignal);
      room.addEventListener('state', this.onState);
      this.applyHint();
      this.timer = setInterval(() => this.tick(), Quality.STEP_MS);
      this.sync();
    }
    get video() { return this.stream.getVideoTracks()[0] || null; }
    get audio() { return this.stream.getAudioTracks()[0] || null; }
    // As estatísticas trazem o tamanho real do quadro; getSettings() pode divergir ao capturar abas e janelas.
    get source() { if (this.frame) return this.frame; const s = this.video ? this.video.getSettings() : {}; return { width: s.width || 1920, height: s.height || 1080 }; }
    get sourceHeight() { return this.source.height; }
    get targetHeight() { return Math.min(this.sourceHeight, this.settings.height || Infinity); }
    ladder() { return Quality.buildLadder(this.targetHeight, this.settings.fps, this.settings.priority); }
    applyHint() {
      if (this.video) this.video.contentHint = this.settings.priority === 'detail' ? 'detail' : 'motion';
      if (this.audio) this.audio.contentHint = 'music';
    }

    sync() {
      const present = new Set(this.room.state.members.map((m) => m.id).filter((id) => id !== this.room.id));
      for (const id of present) {
        const v = this.viewers.get(id);
        if (v) v.missingSince = 0; else this.connect(id);
      }
      // Durante a troca de anfitrião a lista encolhe por instantes: não derruba o vídeo na hora.
      for (const [id, v] of this.viewers) if (!present.has(id) && !v.missingSince) v.missingSince = Date.now();
    }

    connect(id) {
      const pc = new RTCPeerConnection({ iceServers: this.iceServers, bundlePolicy: 'max-bundle' });
      const v = { id, pc, sid: crypto.randomUUID(), missingSince: 0, auto: Quality.createState(Date.now()), stats: null, queue: [], chain: Promise.resolve() };
      this.viewers.set(id, v);
      v.videoTx = pc.addTransceiver(this.video || 'video', { direction: 'sendonly', sendEncodings: [this.encoding(v)] });
      v.audioTx = pc.addTransceiver(this.audio || 'audio', { direction: 'sendonly' });
      this.preferCodec(v);
      pc.onicecandidate = (e) => { if (e.candidate) this.room.signal(id, { sid: v.sid, candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => {
        clearTimeout(v.retry);
        if (pc.connectionState === 'connected') v.failures = 0;
        if (pc.connectionState === 'failed') this.restart(v);
        if (pc.connectionState === 'disconnected') v.retry = setTimeout(() => this.restart(v), 4000);
      };
      this.offer(v);
    }

    restart(v) {
      if (this.viewers.get(v.id) !== v) return;
      v.failures = (v.failures || 0) + 1;
      clearTimeout(v.retry);
      v.retry = setTimeout(() => {
        if (this.viewers.get(v.id) !== v || v.pc.connectionState === 'connected') return;
        this.drop(v.id);
        if (this.room.state.members.some((m) => m.id === v.id)) { this.connect(v.id); this.viewers.get(v.id).failures = v.failures; }
      }, Math.min(1000 * v.failures, 10000));
    }

    preferCodec(v) {
      if (!supportsCodecChoice) return;
      try { v.videoTx.setCodecPreferences(codecOrder(this.settings.codec)); } catch (_) {
        try {
          const ok = RTCRtpReceiver.getCapabilities('video').codecs.map((c) => c.mimeType + c.sdpFmtpLine);
          v.videoTx.setCodecPreferences(codecOrder(this.settings.codec).filter((c) => ok.includes(c.mimeType + c.sdpFmtpLine)));
        } catch (_) { /* fica a ordem padrão do navegador */ }
      }
    }

    offer(v) {
      v.chain = v.chain.then(async () => {
        if (v.pc.signalingState !== 'stable') { v.again = true; return; }
        await v.pc.setLocalDescription(await v.pc.createOffer());
        this.room.signal(v.id, { sid: v.sid, hasAudio: !!this.audio, sdp: { type: 'offer', sdp: v.pc.localDescription.sdp } });
      }).catch((e) => console.warn('offer', e));
    }

    receive(from, data) {
      const v = this.viewers.get(from);
      if (!v || !data || data.sid !== v.sid) return;
      v.chain = v.chain.then(async () => {
        if (data.sdp && data.sdp.type === 'answer' && v.pc.signalingState === 'have-local-offer') {
          // Começa em ~8 Mbps em vez de 0,3 para a imagem já abrir boa.
          const start = Math.round(Math.min(this.settings.bitrate / 1000, 8000));
          const sdp = editFmtp(data.sdp.sdp, ['h264', 'vp8', 'vp9', 'av1'], { 'x-google-start-bitrate': start });
          await v.pc.setRemoteDescription({ type: 'answer', sdp });
          for (const c of v.queue.splice(0)) await v.pc.addIceCandidate(c);
          await this.tune(v);
          if (v.again) { v.again = false; this.offer(v); }
        } else if (data.candidate) {
          if (v.pc.remoteDescription) await v.pc.addIceCandidate(data.candidate); else v.queue.push(data.candidate);
        }
      }).catch((e) => console.warn('signal', e));
    }

    encoding(v) {
      const step = this.settings.auto ? this.ladder()[v.auto.level] || this.ladder().pop() : { height: this.targetHeight, fps: this.settings.fps };
      return {
        maxBitrate: this.settings.bitrate,
        maxFramerate: step.fps,
        scaleResolutionDownBy: Quality.evenScale(this.source.width, this.source.height, step.height),
        priority: 'high', networkPriority: 'high',
      };
    }

    // Um ajuste por vez: chamadas simultâneas a setParameters se anulam.
    tune(v) {
      v.tuning = (v.tuning || Promise.resolve()).then(() => this.applyTuning(v)).catch((e) => console.warn('tune', e));
      return v.tuning;
    }

    async applyTuning(v) {
      const vs = v.videoTx.sender; const p = vs.getParameters();
      if (p.encodings && p.encodings.length) {
        Object.assign(p.encodings[0], this.encoding(v));
        p.degradationPreference = this.settings.priority === 'detail' ? 'maintain-resolution' : 'maintain-framerate';
        await vs.setParameters(p).catch(() => { delete p.degradationPreference; return vs.setParameters(p); }).catch((e) => console.warn('tune', e));
      }
      const as = v.audioTx.sender; const a = as.getParameters();
      if (a.encodings && a.encodings.length) {
        Object.assign(a.encodings[0], { maxBitrate: this.settings.audioBitrate, priority: 'high', networkPriority: 'high' });
        await as.setParameters(a).catch(() => {});
      }
    }

    async update(settings) {
      const codecChanged = settings.codec !== this.settings.codec;
      const ladderChanged = ['height', 'fps', 'priority', 'auto'].some((k) => settings[k] !== this.settings[k]);
      this.settings = settings;
      this.applyHint();
      if (this.video) await this.video.applyConstraints({ frameRate: { ideal: settings.fps, max: settings.fps } }).catch(() => {});
      for (const v of this.viewers.values()) {
        if (ladderChanged) v.auto = Quality.createState(Date.now());
        await this.tune(v);
        if (codecChanged) { this.preferCodec(v); this.offer(v); }
      }
    }

    async replace(stream) {
      const old = this.stream;
      this.stream = stream; this.frame = null;
      this.applyHint();
      for (const v of this.viewers.values()) {
        await v.videoTx.sender.replaceTrack(this.video);
        await v.audioTx.sender.replaceTrack(this.audio);
        this.room.signal(v.id, { sid: v.sid, hasAudio: !!this.audio });
        await this.tune(v);
      }
      old.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    }

    async tick() {
      for (const v of [...this.viewers.values()]) {
        if (v.missingSince && (v.pc.connectionState !== 'connected' || Date.now() - v.missingSince > 60000) && Date.now() - v.missingSince > 6000) { this.drop(v.id); continue; }
        if (v.pc.connectionState !== 'connected') continue;
        try {
          const before = v.stats;
          v.stats = await readStats(v.pc, before);
          if (before) this.audible = v.stats.audioEnergy > before.audioEnergy;
          if (v.stats.source) this.frame = v.stats.source;
          if (this.settings.auto) {
            const ladder = this.ladder();
            const step = ladder[Math.min(v.auto.level, ladder.length - 1)];
            if (Quality.isEncoderSlow(v.stats, step.fps)) v.stats.limitation = 'cpu';
            v.auto = Quality.nextState(v.auto, v.stats, ladder, Date.now());
          }
          // Também reajusta se a janela capturada mudou de tamanho.
          const key = `${v.auto.level} ${this.source.width}x${this.source.height}`;
          if (v.tunedFor !== key) { v.tunedFor = key; await this.tune(v); }
        } catch (_) { /* conexão fechou no meio */ }
      }
      if (this.onstats) this.onstats();
    }

    drop(id) { const v = this.viewers.get(id); if (!v) return; clearTimeout(v.retry); v.pc.onconnectionstatechange = null; v.pc.close(); this.viewers.delete(id); }

    stop() {
      clearInterval(this.timer);
      this.room.removeEventListener('signal', this.onSignal);
      this.room.removeEventListener('state', this.onState);
      for (const id of [...this.viewers.keys()]) this.drop(id);
      this.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    }
  }

  // ---------- Espectador ----------
  class Watcher {
    constructor(room, iceServers) {
      this.room = room; this.iceServers = iceServers; this.chain = Promise.resolve();
      room.addEventListener('signal', (e) => {
        const { from, data } = e.detail;
        if (room.streaming || !data || from !== room.state.streamer) return;
        this.receive(from, data);
      });
      this.timer = setInterval(() => this.tick(), 1000);
    }
    receive(from, data) {
      const isOffer = !!data.sdp && data.sdp.type === 'offer';
      if (isOffer && this.sid !== data.sid) this.open(from, data.sid);
      if (!this.pc || this.sid !== data.sid) return;
      if ('hasAudio' in data) { this.hasAudio = data.hasAudio; if (this.onaudio) this.onaudio(); }
      if (!data.sdp && !data.candidate) return;
      const pc = this.pc;
      // Operações numa conexão já fechada nunca terminam; por isso cada conexão tem a própria fila (ver open).
      this.chain = this.chain.then(async () => {
        if (this.pc !== pc) return;
        if (isOffer) {
          await pc.setRemoteDescription(data.sdp);
          for (const c of this.queue.splice(0)) await pc.addIceCandidate(c);
          const answer = await pc.createAnswer();
          answer.sdp = editFmtp(answer.sdp, ['opus'], { stereo: 1, 'sprop-stereo': 1, maxaveragebitrate: 256000 });
          await pc.setLocalDescription(answer);
          this.room.signal(from, { sid: data.sid, sdp: { type: 'answer', sdp: answer.sdp } });
        } else if (data.candidate) {
          if (pc.remoteDescription) await pc.addIceCandidate(data.candidate); else this.queue.push(data.candidate);
        }
      }).catch((e) => console.warn('watch', e));
    }
    open(from, sid) {
      this.close(true);
      const pc = new RTCPeerConnection({ iceServers: this.iceServers, bundlePolicy: 'max-bundle' });
      this.pc = pc; this.sid = sid; this.queue = []; this.chain = Promise.resolve(); this.stats = null; this.from = from;
      const media = new MediaStream();
      pc.ontrack = (e) => {
        try { e.receiver.jitterBufferTarget = 0; } catch (_) {}
        try { e.receiver.playoutDelayHint = 0; } catch (_) {}
        media.addTrack(e.track);
        if (this.onstream) this.onstream(media);
      };
      pc.onicecandidate = (e) => { if (e.candidate) this.room.signal(from, { sid, candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => { if (this.pc === pc && this.onconnection) this.onconnection(pc.connectionState); };
    }
    async tick() {
      const pc = this.pc;
      if (!pc || pc.connectionState !== 'connected') return;
      try { const s = await readStats(pc, this.stats); if (this.pc === pc) { this.stats = s; if (this.onstats) this.onstats(s); } } catch (_) {}
    }
    close(quiet) {
      if (this.pc) { this.pc.onconnectionstatechange = null; this.pc.close(); }
      this.pc = null; this.sid = null; this.stats = null; this.hasAudio = undefined;
      if (!quiet && this.onstream) this.onstream(null);
    }
    destroy() { clearInterval(this.timer); this.close(); }
  }

  async function capture(settings) {
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 };
    // Abre o seletor em "Janela": permite o som só do aplicativo e mantém as cores certas com HDR ligado.
    const video = { displaySurface: 'window', frameRate: { ideal: settings.fps, max: settings.fps } };
    try {
      return await navigator.mediaDevices.getDisplayMedia({
        video, audio, systemAudio: 'include', windowAudio: settings.windowAudio,
        surfaceSwitching: 'include', selfBrowserSurface: 'exclude', monitorTypeSurfaces: 'include',
      });
    } catch (e) {
      if (e.name !== 'TypeError') throw e;
      return navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    }
  }

  global.Media = { codecsReady, codecOrder, Broadcaster, Watcher, capture, editFmtp };
})(window);
