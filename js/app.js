// Interface: liga os botões à sala (room.js) e ao vídeo (media.js).
(function () {
  'use strict';

  // Ajudam os PCs a se acharem. Se a rede de alguém impedir a conexão direta, é preciso acrescentar aqui um servidor TURN.
  const ICE_SERVERS = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
  ];
  const DEFAULTS = { height: 1080, fps: 60, bitrate: 15, priority: 'motion', auto: true, codec: 'auto', audioBitrate: 160000, windowAudio: 'window' };

  const $ = (id) => document.getElementById(id);
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('tela-direta:' + k)); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem('tela-direta:' + k, JSON.stringify(v)); } catch (_) {} },
  };

  let room = null; let watcher = null; let caster = null; let starting = false;

  // ---------- Ajustes ----------
  const fields = Object.keys(DEFAULTS);
  const saved = { ...DEFAULTS, ...store.get('settings') };
  for (const f of fields) {
    if (f === 'auto') $(f).checked = !!saved[f]; else $(f).value = String(saved[f]);
    if ($(f).tagName === 'SELECT' && $(f).selectedIndex < 0) $(f).value = String(DEFAULTS[f]);
  }
  function readForm() {
    const o = {};
    for (const f of fields) o[f] = f === 'auto' ? $(f).checked : typeof DEFAULTS[f] === 'number' ? Number($(f).value) : $(f).value;
    return o;
  }
  const settings = () => { const f = readForm(); return { ...f, bitrate: f.bitrate * 1e6 }; };
  const showBitrate = () => { $('bitrate-out').textContent = `${$('bitrate').value} Mbps`; };
  showBitrate();
  $('bitrate').addEventListener('input', showBitrate);
  for (const f of fields) $(f).addEventListener('change', () => { store.set('settings', readForm()); if (caster) caster.update(settings()); });

  // Celulares só assistem: os ajustes de transmissão não servem para nada lá.
  const canShare = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  $('settings').hidden = !canShare;
  // Só navegadores baseados no Chromium (Chrome, Edge, Opera, Brave) capturam o som da tela.
  const canSound = !!(navigator.userAgentData || window.chrome);
  const browser = /Firefox\//.test(navigator.userAgent) ? 'O Firefox' : 'Este navegador';
  const hdrScreen = () => matchMedia('(dynamic-range: high)').matches;

  // ---------- Entrada ----------
  $('name').value = store.get('name') || '';
  $('code').value = Rooms.normalizeCode(location.hash.slice(1));
  ($('name').value ? $('code') : $('name')).focus();

  const ERRORS = {
    'peer-unavailable': 'Não achei essa sala. Confira o código ou peça um novo a quem criou.',
    full: `Essa sala já está cheia (${Rooms.MAX_MEMBERS} pessoas).`,
    timeout: 'A conexão demorou demais. Alguma rede pode estar bloqueando o acesso direto; tente de novo ou use outra rede.',
    'browser-incompatible': 'Este navegador não é compatível. Use uma versão atual do Chrome ou do Edge.',
  };

  async function enter(create) {
    const name = $('name').value.trim();
    if (!name) { $('name').reportValidity(); return; }
    const code = Rooms.normalizeCode($('code').value);
    if (!create && code.length !== Rooms.CODE_LENGTH) { $('entry-msg').textContent = `O código tem ${Rooms.CODE_LENGTH} letras e números.`; $('code').focus(); return; }
    store.set('name', name);
    $('join').disabled = $('create').disabled = true;
    $('entry-msg').textContent = create ? 'Criando a sala…' : 'Entrando na sala…';
    const r = new Rooms.Room(name, { config: { iceServers: ICE_SERVERS, sdpSemantics: 'unified-plan' } });
    try {
      await (create ? r.create() : r.join(code));
      $('entry-msg').textContent = '';
      open(r);
    } catch (e) {
      r.leave();
      $('entry-msg').textContent = ERRORS[e.type] || 'Não consegui falar com o servidor de encontro. Verifique sua internet e tente de novo.';
    } finally { $('join').disabled = $('create').disabled = false; }
  }
  $('entry').addEventListener('submit', (e) => { e.preventDefault(); enter(false); });
  $('create').addEventListener('click', () => enter(true));

  // ---------- Sala ----------
  function open(r) {
    room = r;
    history.replaceState(null, '', '#' + r.code);
    $('room-code').textContent = r.code;
    $('home').hidden = true; $('room').hidden = false;
    say('');
    watcher = new Media.Watcher(r, ICE_SERVERS);
    watcher.onstream = (stream) => {
      if (caster) return;
      if ($('video').srcObject !== stream) $('video').srcObject = stream;
      if (stream) play();
      render();
    };
    watcher.onstats = showWatchStats;
    watcher.onaudio = render;
    watcher.onconnection = (s) => {
      if (s === 'connected') say('');
      else if (s === 'disconnected' || s === 'failed') say('A imagem caiu. Reconectando…');
    };
    r.addEventListener('state', () => {
      if (caster && r.state.streamer !== r.id) stopCasting(false, 'Outra pessoa assumiu a transmissão.');
      if (!caster && watcher.pc && r.state.streamer !== watcher.from) watcher.close();
      render();
    });
    r.addEventListener('reconnecting', () => say('Reconectando à sala…'));
    r.addEventListener('reconnected', () => say(''));
    r.addEventListener('lost', () => leave('A conexão com a sala foi perdida.'));
    render();
  }

  function leave(message) {
    if (caster) stopCasting(true);
    if (watcher) watcher.destroy();
    if (room) room.leave();
    watcher = room = null;
    $('video').srcObject = null;
    $('room').hidden = true; $('home').hidden = false;
    $('entry-msg').textContent = message || '';
  }
  $('leave').addEventListener('click', () => leave());
  addEventListener('pagehide', () => { if (room) room.leave(); });

  $('copy').addEventListener('click', async () => {
    const link = location.href.split('#')[0] + '#' + room.code;
    try { await navigator.clipboard.writeText(link); $('copy-label').textContent = 'Convite copiado'; }
    catch (_) { prompt('Copie o convite:', link); }
    setTimeout(() => { $('copy-label').textContent = 'Copiar convite'; }, 2000);
  });

  function say(text) { $('notice').textContent = text; }

  // ---------- Transmitir ----------
  async function choose() {
    try { return await Media.capture(settings()); }
    catch (e) { say(e.name === 'NotAllowedError' ? '' : 'Não consegui capturar a tela: ' + e.message); return null; }
  }
  function watchEnd(stream) { const v = stream.getVideoTracks()[0]; if (v) v.onended = () => stopCasting(true); }
  function audioStatus() {
    if (caster.audio) return caster.audible === false ? 'Som ativado, mas em silêncio agora.' : 'Som ativado.';
    if (!canSound) return `Sem som: ${browser.toLowerCase().replace('firefox', 'Firefox')} não captura o som da tela. Para transmitir com som, copie o convite e abra esta sala no Chrome ou no Edge.`;
    return 'Sem som: a opção de áudio do seletor ficou desligada. Clique em "Trocar tela", escolha de novo e ative o áudio, embaixo na janelinha, antes de compartilhar.';
  }
  function startHint() {
    if (!canSound) return `${browser} não captura o som da tela e transmite com qualidade menor. Para transmitir, copie o convite e abra esta sala no Chrome ou no Edge. Para assistir, pode continuar aqui.`;
    return 'Para ter som, ative a opção de áudio embaixo no seletor. Ela vem desligada.'
      + (hdrScreen() ? ' Sua tela está em HDR: escolha uma janela, porque a tela inteira sai com as cores estouradas.' : '');
  }

  $('start').addEventListener('click', async () => {
    if (starting || caster) return;
    starting = true; render();
    const r = room;
    const stream = await choose();
    if (stream) {
      const ok = r === room && await r.claim();
      if (!ok || r !== room) {
        stream.getTracks().forEach((t) => t.stop());
        if (r === room) say(r.state.streamer ? 'Outra pessoa começou a transmitir primeiro.' : 'Não consegui iniciar. Tente de novo.');
      } else {
        await Media.codecsReady;
        watcher.close();
        caster = new Media.Broadcaster(r, stream, settings(), ICE_SERVERS);
        caster.onstats = render;
        watchEnd(stream);
        preview(stream);
        say('');
      }
    }
    starting = false; render();
  });
  $('swap').addEventListener('click', async () => {
    const stream = await choose();
    if (!stream) return;
    if (!caster) { stream.getTracks().forEach((t) => t.stop()); return; }
    await caster.replace(stream);
    watchEnd(stream); preview(stream); render();
  });
  $('stop').addEventListener('click', () => stopCasting(true));

  function preview(stream) {
    // Só a imagem: tocar o próprio som criaria eco.
    $('video').srcObject = new MediaStream(stream.getVideoTracks());
    $('video').muted = true;
    $('video').play().catch(() => {});
  }
  function stopCasting(release, message) {
    if (!caster) return;
    caster.stop(); caster = null;
    room.streaming = false;
    if (release) room.release();
    $('video').srcObject = null; $('video').muted = false;
    say(message || '');
    render();
  }

  // ---------- Assistir ----------
  function play() {
    const v = $('video');
    v.muted = false;
    v.play().then(() => { $('unmute').hidden = true; }).catch((e) => {
      if (e.name !== 'NotAllowedError') return;
      v.muted = true; v.play().catch(() => {});
      $('unmute').hidden = false;
    });
  }
  $('unmute').addEventListener('click', play);
  $('volume').addEventListener('input', () => { $('video').volume = Number($('volume').value); });
  const toggleFull = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else if ($('stage').requestFullscreen) $('stage').requestFullscreen();
    else if ($('video').webkitEnterFullscreen) $('video').webkitEnterFullscreen();
  };
  $('full').addEventListener('click', toggleFull);
  $('video').addEventListener('dblclick', toggleFull);
  $('stage').addEventListener('touchstart', () => $('stage').classList.toggle('touched'), { passive: true });

  const mbps = (b) => `${((b || 0) / 1e6).toFixed(1).replace('.', ',')} Mbps`;
  const pct = (l) => (l > 0.001 ? `, ${(l * 100).toFixed(1).replace('.', ',')}% de perda` : '');
  function showWatchStats(s) {
    if (!s.width) { $('watch-stats').textContent = 'Aguardando imagem…'; return; }
    const delay = Math.round((s.rtt || 0) / 2 + (s.buffer || 0));
    $('watch-stats').textContent = `${s.width}×${s.height}, ${s.fps} FPS, ${mbps(s.bitrate)}, rede + buffer ${delay} ms${pct(s.loss)}, conexão ${s.relay ? 'retransmitida' : 'direta'}`;
  }

  // ---------- Desenho da tela ----------
  function render() {
    if (!room) return;
    const { members, streamer } = room.state;
    const live = !!caster;
    const other = streamer && streamer !== room.id ? members.find((m) => m.id === streamer) : null;
    const watching = !live && !!$('video').srcObject;

    $('empty').hidden = live || watching;
    $('empty-text').textContent = starting ? 'Escolha no seletor do navegador o que quer mostrar.'
      : streamer && !live ? `Conectando à tela de ${other ? other.name : 'quem está transmitindo'}…`
      : members.length < 2 ? canShare ? 'Envie o convite para quem vai assistir. Você já pode começar.' : 'Envie o convite. Este aparelho só consegue assistir.' : 'Ninguém está transmitindo agora.';
    $('start').hidden = !!streamer || starting || !canShare;
    $('player').hidden = !watching;
    if (!watching) $('unmute').hidden = true;
    $('live-actions').hidden = !live;
    $('audio-hint').hidden = $('start').hidden;
    $('audio-hint').textContent = startHint();
    $('no-audio').hidden = !watching || watcher.hasAudio !== false;
    if (live) { $('audio-status').textContent = audioStatus(); $('audio-status').classList.toggle('warn', !caster.audio); }
    $('hdr-status').hidden = !live || !hdrScreen() || !caster.video || caster.video.getSettings().displaySurface !== 'monitor';

    $('members').replaceChildren(...members.map((m) => {
      const li = document.createElement('li');
      const who = document.createElement('span'); who.className = 'who';
      who.textContent = m.name + (m.id === room.id ? ' (você)' : '');
      li.append(who);
      if (m.id === streamer) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = ' transmitindo'; li.append(t); }
      const v = live && caster.viewers.get(m.id);
      if (v) {
        const small = document.createElement('small');
        const s = v.stats;
        small.textContent = v.pc.connectionState !== 'connected' ? 'Conectando…'
          : !s || !s.height ? 'Conectado'
          : `${s.height}p, ${s.fps} FPS, ${mbps(s.bitrate)}, ${s.codec}, ping ${Math.round(s.rtt || 0)} ms${pct(s.loss)}${s.relay ? ', retransmitida' : ''}`;
        li.append(small);
        if (v.auto.level > 0) { const r = document.createElement('small'); r.textContent = `Qualidade reduzida: ${v.auto.reason}`; li.append(r); }
      }
      return li;
    }));
  }

  // Para os testes automáticos.
  window.__app = { get room() { return room; }, get caster() { return caster; }, get watcher() { return watcher; } };
})();
