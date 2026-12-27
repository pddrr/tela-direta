// Sala: quem está nela, quem está transmitindo e troca de mensagens de conexão.
// Um dos participantes hospeda o "lobby". Se ele sair, outro assume com o mesmo código.
(function (global) {
  'use strict';

  const PREFIX = 'tela-direta-v1-';
  const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sem 0/O, 1/I/L
  const CODE_LENGTH = 6;
  const MAX_MEMBERS = 6;
  const PING_MS = 3000;
  const DEAD_MS = 15000;
  const HOST_DEAD_MS = 9000;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const cleanName = (n) => String(n == null ? '' : n).replace(/\s+/g, ' ').trim().slice(0, 24) || 'Convidado';

  function newCode() {
    let out = '';
    while (out.length < CODE_LENGTH) {
      const b = crypto.getRandomValues(new Uint8Array(1))[0];
      if (b < 256 - (256 % ALPHABET.length)) out += ALPHABET[b % ALPHABET.length];
    }
    return out;
  }
  const normalizeCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);

  function openPeer(id, options) {
    return new Promise((resolve, reject) => {
      const peer = id ? new Peer(id, options) : new Peer(options);
      const timer = setTimeout(() => { peer.destroy(); reject(Object.assign(new Error('timeout'), { type: 'timeout' })); }, 12000);
      peer.once('open', () => { clearTimeout(timer); resolve(peer); });
      peer.on('error', (e) => {
        if (!peer.open) { clearTimeout(timer); peer.destroy(); reject(e); }
      });
      // Queda só com o servidor de encontro: a sala segue, tentamos voltar.
      peer.on('disconnected', () => {
        setTimeout(() => { if (!peer.destroyed && peer.disconnected) { try { peer.reconnect(); } catch (_) {} } }, 2000);
      });
    });
  }

  // ---------- Lobby (roda no navegador de quem hospeda) ----------
  class Lobby {
    constructor(peer, hostId, inheritedStreamer) {
      this.peer = peer;
      this.hostId = hostId;
      this.members = new Map(); // id -> { name, link, seen }
      this.streamer = inheritedStreamer || null;
      this.graceUntil = inheritedStreamer ? Date.now() + 15000 : 0;
      peer.on('connection', (conn) => {
        const link = { send: (m) => { if (conn.open) conn.send(m); }, close: () => conn.close() };
        conn.on('data', (m) => this.receive(conn.peer, m, link));
        conn.on('close', () => this.remove(conn.peer, link));
        conn.on('error', () => this.remove(conn.peer, link));
      });
      this.timer = setInterval(() => this.sweep(), PING_MS);
    }

    receive(id, m, link) {
      if (!m || typeof m !== 'object') return;
      const me = this.members.get(id);
      if (me) me.seen = Date.now();
      if (m.t === 'hello') {
        if (!me && this.members.size >= MAX_MEMBERS) { link.send({ t: 'full' }); return; }
        this.members.set(id, { name: this.uniqueName(cleanName(m.name), id), link, seen: Date.now() });
        if (m.streaming) {
          if (!this.streamer || this.streamer === id) this.streamer = id;
          else link.send({ t: 'denied' });
        } else if (this.streamer === id) this.streamer = null;
        this.broadcast();
        return;
      }
      if (!me) return;
      if (m.t === 'ping') link.send({ t: 'pong' });
      else if (m.t === 'claim') {
        // Única regra de quem transmite: o primeiro que chegar, até parar ou cair.
        if (this.streamer && this.streamer !== id) { link.send({ t: 'denied' }); return; }
        this.streamer = id;
        link.send({ t: 'granted' });
        this.broadcast();
      } else if (m.t === 'release') {
        if (this.streamer === id) { this.streamer = null; this.broadcast(); }
      } else if (m.t === 'signal') {
        const to = this.members.get(m.to);
        // Só passa conversa em que um dos lados é o transmissor.
        if (to && (this.streamer === id || this.streamer === m.to)) to.link.send({ t: 'signal', from: id, data: m.data });
      } else if (m.t === 'bye') this.remove(id, link);
    }

    uniqueName(name, id) {
      const used = new Set([...this.members].filter(([k]) => k !== id).map(([, v]) => v.name));
      let out = name;
      for (let i = 2; used.has(out); i++) out = `${name} (${i})`;
      return out;
    }

    remove(id, link) {
      const m = this.members.get(id);
      if (!m || (link && m.link !== link)) return;
      this.members.delete(id);
      if (this.streamer === id) this.streamer = null;
      this.broadcast();
    }

    sweep() {
      const now = Date.now();
      for (const [id, m] of [...this.members]) if (now - m.seen > DEAD_MS) { m.link.close(); this.remove(id); }
      if (this.graceUntil && now > this.graceUntil) {
        this.graceUntil = 0;
        if (this.streamer && !this.members.has(this.streamer)) { this.streamer = null; this.broadcast(); }
      }
    }

    broadcast() {
      const msg = { t: 'state', host: this.hostId, streamer: this.streamer, members: [...this.members].map(([id, m]) => ({ id, name: m.name })) };
      for (const m of this.members.values()) m.link.send(msg);
    }

    destroy() { clearInterval(this.timer); this.peer.destroy(); }
  }

  // ---------- Participante ----------
  class Room extends EventTarget {
    constructor(name, options) {
      super();
      this.name = cleanName(name);
      this.options = options || {};
      this.state = { host: null, streamer: null, members: [] };
      this.streaming = false;
      this.closed = false;
    }
    get id() { return this.peer && this.peer.id; }
    get hosting() { return !!this.lobby; }
    emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

    async create() {
      this.peer = await openPeer(null, this.options);
      for (let i = 0; ; i++) {
        this.code = newCode();
        try { this.lobby = new Lobby(await openPeer(PREFIX + this.code, this.options), this.peer.id); break; }
        catch (e) { if (e.type !== 'unavailable-id' || i > 4) throw e; }
      }
      this.attachLocal();
      await this.waitState();
    }

    async join(code) {
      this.code = normalizeCode(code);
      this.peer = await openPeer(null, this.options);
      // Se quem hospedava acabou de sair, a sala some por alguns segundos até outro assumir.
      const limit = Date.now() + 8000;
      for (;;) {
        try { await this.attachRemote(); break; }
        catch (e) { if (e.type !== 'peer-unavailable' || Date.now() > limit) throw e; await sleep(1000); }
      }
      await this.waitState();
    }

    attachLocal() {
      const id = this.peer.id;
      const lobby = this.lobby;
      // setTimeout imita a rede: nenhuma resposta chega no meio de quem enviou.
      const back = { send: (m) => setTimeout(() => this.receive(m), 0), close() {} };
      this.link = { send: (m) => setTimeout(() => lobby.receive(id, m, back), 0), close() {} };
      this.greet();
    }

    attachRemote(timeout = 15000) {
      return new Promise((resolve, reject) => {
        const conn = this.peer.connect(PREFIX + this.code, { reliable: true });
        const link = { send: (m) => { if (conn.open) conn.send(m); }, close: () => conn.close() };
        let opened = false;
        const finish = (err) => { clearTimeout(timer); this.peer.off('error', onError); if (err) { conn.close(); reject(err); } else resolve(); };
        const timer = setTimeout(() => finish(Object.assign(new Error('timeout'), { type: 'timeout' })), timeout);
        const onError = (e) => { if (!opened) finish(e); };
        this.peer.on('error', onError);
        conn.on('error', onError);
        conn.on('open', () => { opened = true; this.link = link; this.greet(); finish(); });
        conn.on('data', (m) => { if (this.link === link) this.receive(m); });
        conn.on('close', () => { if (opened && this.link === link) this.recover(); });
      });
    }

    greet() {
      this.lastPong = Date.now();
      this.send({ t: 'hello', name: this.name, streaming: this.streaming });
      clearInterval(this.pinger);
      this.pinger = setInterval(() => {
        if (Date.now() - this.lastPong > HOST_DEAD_MS) { this.recover(); return; }
        this.send({ t: 'ping' });
      }, PING_MS);
    }

    waitState() {
      return new Promise((resolve, reject) => {
        const done = (fn, v) => { clearTimeout(timer); this.removeEventListener('state', ok); this.removeEventListener('full', full); fn(v); };
        const ok = () => done(resolve);
        const full = () => done(reject, Object.assign(new Error('full'), { type: 'full' }));
        const timer = setTimeout(() => done(reject, Object.assign(new Error('timeout'), { type: 'timeout' })), 10000);
        this.addEventListener('state', ok);
        this.addEventListener('full', full);
      });
    }

    send(m) { if (this.link) this.link.send(m); }

    receive(m) {
      if (this.closed || !m) return;
      this.lastPong = Date.now();
      if (m.t === 'state') {
        this.state = { host: m.host, streamer: m.streamer, members: m.members };
        this.emit('state');
        // Despedida de quem hospedava: já procura o novo lugar da sala.
        if (!this.lobby && !m.members.some((x) => x.id === m.host)) this.recover();
      }
      else if (m.t === 'signal') this.emit('signal', { from: m.from, data: m.data });
      else if (m.t === 'granted' || m.t === 'denied' || m.t === 'full') this.emit(m.t);
    }

    // Pede a vez; o lobby decide.
    async claim() {
      // Durante a troca de anfitrião o pedido se perderia: espera a sala voltar.
      for (let i = 0; i < 200 && !this.link && !this.closed; i++) await sleep(100);
      if (!this.link) return false;
      return new Promise((resolve) => {
        const done = (v) => { clearTimeout(timer); this.removeEventListener('granted', yes); this.removeEventListener('denied', no); resolve(v); };
        const yes = () => { this.streaming = true; done(true); };
        const no = () => done(false);
        const timer = setTimeout(() => { this.send({ t: 'release' }); done(false); }, 6000);
        this.addEventListener('granted', yes);
        this.addEventListener('denied', no);
        this.send({ t: 'claim' });
      });
    }
    release() { this.streaming = false; this.send({ t: 'release' }); }
    signal(to, data) { this.send({ t: 'signal', to, data }); }

    // Quem hospedava saiu: reencontra a sala ou assume o lugar. O vídeo não depende disto.
    async recover() {
      if (this.closed || this.recovering) return;
      this.recovering = true;
      clearInterval(this.pinger);
      const old = this.link; this.link = null; if (old) old.close();
      this.emit('reconnecting');
      const others = this.state.members.filter((m) => m.id !== this.id).length;
      // O próximo da fila assume; os demais esperam por ele.
      const order = Math.max(0, this.state.members.filter((m) => m.id !== this.state.host).findIndex((m) => m.id === this.id));
      const deadline = Date.now() + 90000;
      let connectFirst = order > 0;
      await sleep(700 + order * 1500);
      while (!this.closed && Date.now() < deadline) {
        if (connectFirst) { try { await this.attachRemote(4000); break; } catch (_) {} }
        connectFirst = true;
        if (this.closed) return;
        try {
          const p = await openPeer(PREFIX + this.code, this.options);
          if (this.closed) { p.destroy(); return; }
          this.lobby = new Lobby(p, this.peer.id, others && this.state.streamer !== this.state.host ? this.state.streamer : null);
          this.attachLocal();
          break;
        } catch (_) {}
        await sleep(300 + Math.random() * 700);
      }
      this.recovering = false;
      if (this.closed) return;
      if (this.link) this.emit('reconnected'); else this.emit('lost');
    }

    leave() {
      if (this.closed) return;
      this.send({ t: 'bye' });
      this.closed = true;
      clearInterval(this.pinger);
      const { lobby, peer } = this;
      if (lobby) lobby.remove(this.id);
      // Dá tempo de a despedida sair antes de fechar.
      setTimeout(() => { if (lobby) lobby.destroy(); if (peer) peer.destroy(); }, 250);
    }
  }

  global.Rooms = { Room, Lobby, newCode, normalizeCode, cleanName, CODE_LENGTH, MAX_MEMBERS };
})(window);
