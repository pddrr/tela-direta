// Qualidade automática: decide, para CADA espectador, qual resolução/FPS enviar.
// Só funções puras aqui (sem WebRTC), para dar para testar em tests/.
(function (global) {
  'use strict';

  const HEIGHTS = [2160, 1440, 1080, 720, 540, 360];
  const BITS_PER_PIXEL = 0.05; // mínimo para a imagem continuar aceitável

  const STEP_MS = 2000;        // intervalo entre medições
  const WARMUP_MS = 8000;      // o navegador precisa de alguns segundos para medir a rede
  const BAD_SAMPLES = 2;       // piora rápido...
  const GOOD_SAMPLES = 5;      // ...melhora com cautela
  const TRIAL_SAMPLES = 15;    // sem medição de folga, arrisca subir após ~30 s limpos

  function neededBitrate(height, fps) {
    return height * height * (16 / 9) * fps * BITS_PER_PIXEL;
  }

  // Degraus do melhor para o pior. O nível 0 é sempre o que o transmissor pediu.
  function buildLadder(sourceHeight, fps, priority) {
    const heights = [sourceHeight, ...HEIGHTS.filter((h) => h < sourceHeight * 0.9)];
    const steps = [];
    if (priority === 'detail') {
      // Texto e código: sacrifica o FPS antes da resolução.
      for (const f of [fps, 30, 15]) if (f === fps || f < fps) steps.push({ height: heights[0], fps: f });
      const low = Math.min(fps, 15);
      for (const h of heights.slice(1)) steps.push({ height: h, fps: low });
    } else {
      // Jogos e vídeo: mantém a fluidez e reduz a resolução.
      for (const h of heights) steps.push({ height: h, fps });
      if (fps > 30) steps.push({ height: heights[heights.length - 1], fps: 30 });
    }
    return steps;
  }

  // As placas de vídeo recusam largura ou altura ímpar e o navegador cai para o processador.
  // Acha a menor redução a partir da desejada em que as duas medidas ficam pares.
  function evenScale(width, height, targetHeight) {
    const base = Math.max(1, height / targetHeight);
    if (!width || !height) return base;
    const even = (s) => Math.round(width / s) % 2 === 0 && Math.round(height / s) % 2 === 0;
    for (let s = base; s < base * 1.05; s += 0.0005) if (even(s)) return s;
    return base;
  }

  // O navegador nem sempre acusa falta de processador: compara o que a tela gera com o que sai.
  function isEncoderSlow({ sourceFps, fps, encodeMs }, targetFps) {
    const wanted = Math.min(sourceFps || 0, targetFps);
    return wanted > 0 && fps < wanted * 0.8 && encodeMs > (1000 / wanted) * 0.9;
  }

  function createState(now) {
    return { level: 0, good: 0, bad: 0, startedAt: now, upgradedAt: 0, patience: 1, reason: '' };
  }

  // sample: { available (bps ou null), loss (0..1), limitation: 'none'|'cpu'|'bandwidth'|'other' }
  function nextState(prev, sample, ladder, now) {
    const s = { ...prev };
    s.level = Math.min(s.level, ladder.length - 1);
    if (now - s.startedAt < WARMUP_MS) return s;

    const need = (i) => neededBitrate(ladder[i].height, ladder[i].fps);
    const known = typeof sample.available === 'number' && sample.available > 0;
    const loss = sample.loss || 0;
    const cpu = sample.limitation === 'cpu';
    // "available" também fica baixo com a tela parada; só conta se o navegador disser que falta banda.
    const starved = known && sample.limitation === 'bandwidth' && sample.available < need(s.level) * 0.9;

    if (cpu || starved || loss > 0.08) {
      s.good = 0;
      s.bad += 1;
      if (s.bad >= BAD_SAMPLES && s.level < ladder.length - 1) {
        // Subiu há pouco e já caiu: espera mais antes de tentar de novo.
        if (s.upgradedAt && now - s.upgradedAt < 20000) s.patience = Math.min(s.patience * 2, 4);
        s.level += 1;
        s.bad = 0;
        s.reason = cpu ? 'PC do transmissor' : 'internet';
      }
      return s;
    }

    s.bad = 0;
    if (s.level === 0) { s.good = 0; s.reason = ''; return s; }
    if (loss > 0.04) { s.good = 0; return s; }

    const roomy = known && sample.available >= need(s.level - 1) * 1.15;
    // Já está no limite da rede: não adianta arriscar subir.
    if (!roomy && sample.limitation === 'bandwidth') { s.good = 0; return s; }
    s.good += 1;
    const wait = (roomy ? GOOD_SAMPLES : TRIAL_SAMPLES) * s.patience;
    if (s.good >= wait) {
      s.level -= 1;
      s.good = 0;
      s.upgradedAt = now;
      if (s.level === 0) s.reason = '';
    }
    return s;
  }

  global.Quality = { buildLadder, createState, nextState, neededBitrate, evenScale, isEncoderSlow, STEP_MS };
})(window);
