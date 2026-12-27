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
- **Aba**: marque "Compartilhar também o áudio da guia". É a opção mais confiável.
- **Tela inteira** (Windows): marque o áudio do sistema. Vai o som do PC todo, inclusive de chamadas.
- **Janela**: vai sem som (limite do Chrome). Use aba ou tela inteira.
- Firefox e celulares servem para assistir.

## Qualidade automática
Cada espectador recebe o próprio vídeo. Quando a internet dele, a sua ou o seu PC não aguentam, só o vídeo afetado é reduzido, e volta a subir quando melhora.
"Fluidez" reduz a resolução; "Nitidez" reduz primeiro o FPS.

## Bom saber
- O vídeo não passa pelo GitHub nem pelo PeerJS. O servidor público do PeerJS só apresenta os PCs uns aos outros.
- Quem tem o código entra. Os participantes podem descobrir o IP uns dos outros.
- Se a rede de alguém impedir a conexão direta (alguns 4G, empresas e provedores com CGNAT), é preciso um servidor TURN em `ICE_SERVERS`, em `js/app.js`. Nenhum vem incluído.
- Se quem criou a sala sair, outra pessoa assume e o código continua valendo.

Testes da lógica de qualidade: abra `tests/quality.html`. Usa [PeerJS](https://peerjs.com) 1.5.4 (licença MIT).
