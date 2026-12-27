# Tela Direta

Transmissão de tela com som, direto entre navegadores (WebRTC). Salas por código, até 6 pessoas, uma transmitindo por vez.

## Testar no PC
Abra `index.html` no Chrome ou no Edge, crie uma sala e entre com o código em outra janela.
Quem está em outro PC precisa do site publicado.

## Publicar no GitHub Pages
1. Em github.com, crie um repositório **público** (ex.: `tela-direta`).
2. **Add file > Upload files**: arraste todo o conteúdo desta pasta, com as subpastas `js` e `vendor`. Confirme em **Commit changes**.
3. **Settings > Pages**: em *Branch*, escolha `main` e `/ (root)`, depois **Save**.
4. Em alguns minutos o site abre em `https://SEU-USUARIO.github.io/tela-direta/`.

## Som
Transmita pelo Chrome ou pelo Edge. **Ative a opção de áudio embaixo no seletor**: ela vem desligada.
- **Janela**: leva só o som do aplicativo (ou do PC inteiro, em Avançado). É a melhor opção para jogos e programas.
- **Guia**: leva o som da guia.
- **Tela inteira**: leva o som do PC todo.
- Firefox, Safari e celulares servem para assistir. O Firefox não captura o som da tela.

## HDR
Com o HDR do Windows ligado, compartilhe a **janela** do jogo ou programa: as cores saem corretas. A **tela inteira** sai clara demais e estourada, porque o navegador converte mal o HDR.
A transmissão é sempre em SDR; os navegadores não entregam a captura em HDR. Se o jogo não aparecer na lista, use o modo "janela sem bordas".

## Qualidade automática
Cada espectador recebe o próprio vídeo. Quando a internet dele, a sua ou o seu PC não aguentam, só o vídeo afetado é reduzido, e volta a subir quando melhora.
"Fluidez" reduz a resolução; "Nitidez" reduz primeiro o FPS.

## Bom saber
- O vídeo não passa pelo GitHub nem pelo PeerJS. O servidor público do PeerJS só apresenta os PCs uns aos outros.
- Quem tem o código entra. Os participantes podem descobrir o IP uns dos outros.
- Se a rede de alguém impedir a conexão direta (alguns 4G, empresas e provedores com CGNAT), é preciso um servidor TURN em `ICE_SERVERS`, em `js/app.js`. Nenhum vem incluído.
- Se quem criou a sala sair, outra pessoa assume e o código continua valendo.

Testes da lógica de qualidade: abra `tests/quality.html`. Usa [PeerJS](https://peerjs.com) 1.5.4 (licença MIT).
