# vdz

Transmissão ao vivo de uma janela do Windows para o navegador. O vídeo e o áudio vão direto de quem transmite para quem assiste (WebRTC). O servidor só entrega as páginas e encaminha as mensagens que abrem essa conexão. Ele não recebe nem reenvia a mídia.

No app Electron, a mesma captura pode ir ao mesmo tempo para a Kick por RTMPS. O FFmpeg empacotado converte o WebM da página e publica no ingest.

Versão atual: **2.8.0**. Interface e comentários em português.

## Como rodar

Há dois pacotes npm. A raiz é só o servidor Node. O app Electron vive em `electron/`, com o próprio `package.json`.

- Na raiz, `npm install` e `npm start` sobem só o servidor em `http://localhost:3000` (`node server.js`; `PORT` no ambiente troca a porta). Serve para assistir e transmitir pelo navegador, contra esse servidor.
- Em `electron/`, `npm install` e `node build-audio.js` compilam `electron/win-audio.exe` se o `.cs` estiver mais novo. `npx electron .` abre o Electron. A janela carrega `VDZ_URL` em `electron/main.js`: `https://zany-lightgray-dinosaur-44.hostingersite.com/stream?version=<versão do app>`. Edição em `public/` vale no servidor local; o Electron aponta para produção.
- Em `electron/`, `npm run build` faz o mesmo build do capturador e gera o instalador NSIS `vdz_<versão>.exe` em `dist/` (um clique, por usuário, atalho "vdz", idioma pt-BR). O executável nativo entra em `resources/win-audio.exe`. O FFmpeg de `ffmpeg-static` entra em `resources/ffmpeg.exe`, com a licença em `resources/licenses/`.

O compilador é o `csc.exe` do .NET Framework 4.x que já vem no Windows (`Framework64\v4.0.30319`). Não há SDK à parte. `electron/win-audio.exe` está no git; o fonte é o `.cs`.

`VDZ_URL` fica antes de `open()`. O app de desenvolvimento e o empacotado usam a mesma URL de produção.

A Kick lê `electron/env.json` (`RTMPS_URL` e `RTMPS_KEY`). Esse arquivo fica fora do git (`electron/.gitignore`). O modelo é `electron/env.example.json`. Sem o JSON o processo principal não sobe.

## Peças

| Peça                     | Arquivo                                          | Papel                                               |
| ------------------------ | ------------------------------------------------ | --------------------------------------------------- |
| Sinalização              | `server.js`                                      | HTTP estático + WebSocket na mesma porta            |
| Quem assiste             | `public/index.html`, `list.html`, `video.html`   | Mosaico, lista de lives e player                    |
| Quem transmite           | `public/stream.html`                             | Captura, prévia, ofertas WebRTC e saída para a Kick |
| Compartilhado no browser | `public/common.js`                               | Servidores STUN e `showError`                       |
| PCM da janela            | `public/pcm-worklet.js`                          | AudioWorklet que toca o PCM no `MediaStream`        |
| App de captura           | `electron/package.json`, `main.js`, `preload.js` | Pacote Electron, janela, fonte, PCM e FFmpeg        |
| Áudio da janela          | `electron/win-audio.cs`                          | Loopback WASAPI do processo da janela               |
| Credenciais da Kick      | `electron/env.json`                              | URL RTMPS e chave de stream (local, fora do git)    |
| Visual                   | `public/styles.css`                              | Único CSS em uso                                    |

## Páginas

O Express entrega cada HTML numa rota fixa. `express.static` serve o resto de `public/` com `index: false`, para um `index.html` solto não tomar o lugar de `/`.

- `GET /` — `index.html`. Mosaico de 1 a 4 quadros. Cada quadro abre `/list`. A barra (menos, mais, tela cheia) aparece com o mouse e some após 3 s parado. O mouse dentro do iframe não borbulha: cada quadro registra `mousemove` no próprio documento. `mouseleave` espera 200 ms, porque cruzar para a barra também dispara esse evento. Quadro que sai do mosaico troca o `src` por `about:blank`, para o socket e o WebRTC daquele iframe fecharem.
- `GET /list` — lista de quem está no ar. Cada nome abre `/video?id=<nome>`. No Electron, redireciona para `/update`. O botão de download aparece em todo quadro e baixa `https://github.com/brandaorodrigo/vdz/releases/download/<versão>/vdz_<versão>.exe`.
- `GET /video` — player de uma live WebRTC. No Electron, também vai para `/update`.
- `GET /stream` — tela de transmissão. No Electron, continua só se `?version=` for exatamente `2.8.0`; qualquer outra versão vai para `/update`.
- `GET /update` — pede para baixar o mesmo instalador no GitHub Releases.
- `GET /ping` — `204` vazio. `/video` chama ao abrir e de novo a cada 1 minuto. `/stream` chama no mesmo intervalo só enquanto a live VDZ está no ar (`stayAwake`). Serve para o host não dormir.

A versão do app está em `electron/package.json` (o Electron manda `app.getVersion()` na query), na checagem de `public/stream.html` e nas URLs de `public/list.html` e `public/update.html`. O `package.json` da raiz acompanha a mesma versão. Ao mudar a versão, esses lugares precisam acompanhar. O instalador gerado se chama `vdz_<versão>.exe` e o link aponta para o asset dessa tag no GitHub Releases.

## Papéis no WebSocket

Cada socket assume um papel uma vez. Mensagem que não é JSON é ignorada. O socket só envia se `readyState === 1`.

Estado no servidor:

- `broadcasters`: nome → socket de quem transmite. O id da live **é** o nome.
- `watchers`: id numérico crescente → socket de quem assiste. Cada um guarda `broadcasterId`.
- `lobbies`: sockets da lista, que não assistem nem transmitem.
- `nextId`: próximo id de espectador, a partir de 1.

Nome válido: `readName` deixa só `[a-z0-9]`, no máximo 40 caracteres. Vazio responde `need-name`. Nome já em `broadcasters` responde `name-taken`. A página aplica a mesma limpeza no input.

### Mensagens

Cliente → servidor:

| `type`        | Quem                                     | Efeito                                                              |
| ------------- | ---------------------------------------- | ------------------------------------------------------------------- |
| `broadcaster` | página `/stream`, com `name`             | entra no ar e publica a lista                                       |
| `stop`        | broadcaster                              | sai do ar, avisa os watchers e publica a lista                      |
| `lobby`       | `/list`                                  | passa a receber `{ type: 'online', list }` na hora e a cada mudança |
| `watcher`     | `/video`, com `id`                       | se a live existe, pede ao transmissor `{ type: 'watcher', id }`     |
| `offer`       | broadcaster, com `id` do watcher e `sdp` | encaminha ao watcher, com `id` do broadcaster                       |
| `answer`      | watcher, com `id` do broadcaster e `sdp` | só se `id` for a live que ele escolheu                              |
| `candidate`   | os dois, com `id` do outro lado          | mesmo filtro de papel e de id                                       |

Servidor → cliente, além do encaminhamento: `online` (`{ id, name }[]`), `need-name`, `name-taken`, `gone` (watcher pediu uma live que não existe), `stop` (a live acabou), `watcher-gone` (o espectador caiu; o transmissor fecha só aquele `RTCPeerConnection`).

Ao cair a conexão: broadcaster encerra a live; lobby sai do conjunto; watcher é removido e o transmissor recebe `watcher-gone`.

`list` de `online` é `{ id, name }`. Na prática os dois são o nome. A lista ainda filtra ids com `/^[a-z0-9]+$/`.

## WebRTC

`common.js` define `window.iceServers`: cinco STUN do Google e um da Cloudflare. Não há TURN. Quem estiver atrás de NAT simétrico pode não conectar.

Fluxo de uma live:

1. `/stream` captura a mídia, mostra a prévia muda e envia `broadcaster`.
2. `/list` já está como `lobby` e redesenha quando chega `online`.
3. `/video?id=` envia `watcher`. O servidor manda `watcher` ao transmissor com um id numérico.
4. O transmissor cria um `RTCPeerConnection` só para esse id, adiciona a faixa de vídeo e, se houver, a de áudio, gera a offer e manda `offer`.
5. O espectador responde com `answer`. Candidatos ICE que chegaram cedo ficam numa fila até existir `remoteDescription`.
6. `ontrack` no espectador joga o `MediaStream` no `<video>`. O vídeo começa mudo para o autoplay passar. A barra de volume (0–100%) escreve em `video.volume`; volume 0 também deixa `muted`. Os controles aparecem com o mouse sobre o vídeo e somem após 3 s parado. O botão de sair, os tipos `gone` / `stop`, o fim da faixa de vídeo, `mute` da faixa por 600 ms, `connectionState === 'failed'` e `disconnected` por 1,5 s voltam para `/list`. O `<video>` é esvaziado e removido antes da troca, para o último quadro não ficar por cima da lista. `gone` e `stop` são tratados na hora, fora da fila.

No transmissor, as mensagens WebSocket são aplicadas em série (`chain`). No espectador também, menos `gone` e `stop`.

Qualidade (selects em `/stream`: 720p ou 480p, 60 ou 30 fps, 5 ou 10 Mb; padrão 720p, 60 fps, 10 Mb):

- `readQuality` lê resolução, fps e bitrate.
- `applyConstraints` pede isso à faixa de vídeo.
- `setParameters` em cada sender de vídeo fixa `minBitrate` e `maxBitrate` no valor escolhido (5 ou 10 Mb), `maxFramerate` e `scaleResolutionDownBy` se a captura vier maior que o pedido.
- Mudanças entram numa fila (`qualityChain`) para não se atropelarem. Nome, janela e o checkbox da Kick ficam travados no ar; resolução, fps e bitrate continuam mudando no WebRTC. O mesmo botão começa e para. Parar manda `stop` antes de fechar os peer connections. O reload da página espera esse envio sair; no mesmo instante o socket fecha e quem assiste não recebe o `stop`. Parar o compartilhamento no navegador também chama `stopAll`.

## Kick

A saída RTMPS é independente da sinalização VDZ. Só o app Electron tem `kickStart`, `kickChunk` e `kickStop`. No navegador, marcar o checkbox mostra "Transmissão para a Kick disponível no app vdz". App antigo sem esses métodos pede atualização.

Com o checkbox marcado, depois de entrar no ar no VDZ:

1. `kickStart` sobe o FFmpeg com a qualidade lida naquele momento (valores fora de 480/720, 30/60, 854/1280 e 5/10 Mb voltam ao padrão 720p, 30 fps, 5 Mb no processo principal; a página manda o que está nos selects).
2. A página grava a captura com `MediaRecorder` (`video/webm;codecs=vp8,opus`, ou vp8, ou webm), 500 ms por fragmento, áudio a 160 kb/s.
3. Cada fragmento vai em série (`kickChain`) por `kickChunk` ao stdin do FFmpeg. A promise espera o stdin aceitar os bytes.
4. O FFmpeg lê Matroska em `pipe:0`, mapeia o vídeo e o áudio se houver, e publica FLV em `${RTMPS_URL}/${RTMPS_KEY}`. Vídeo: `libx264`, `veryfast`, `zerolatency`, `yuv420p`, escala e fps pedidos, bitrate constante, GOP de 2 s. Áudio: AAC 160 kb/s, 48 kHz.
5. `kickStop` fecha o stdin e espera o processo sair, até 3 s; depois mata. `before-quit` também mata o FFmpeg.

Erro ao spawnar o FFmpeg ou saída com código diferente de 0 (sem `kick-stop` em curso) chega na página como `kick-error`. A página mostra a mensagem e chama `stopKick`. A live VDZ segue. Qualidade mudada no ar vale para os senders WebRTC; o encoder da Kick fica com os valores de `kickStart`.

## Captura no Electron

A janela é 400×700, sem menu, sem redimensionar, fundo preto, oculta até `ready-to-show`. `backgroundThrottling: false` para o stream não pausar sem foco. `contextIsolation` e `sandbox` ligados, sem Node na página. A página só vê `window.vdz`, exposto por `preload.js`. O ícone da janela e o do instalador são `electron/icon.png`.

Em `/stream`, `desktop()` trata `window.vdz` como API nativa só se existirem `choose` e `windows`. No navegador, `<img id="vdz">` ocupa `window.vdz`; nesse caso a captura é `getDisplayMedia({ audio: true, video })`, com o seletor do próprio browser.

No app:

1. `windows` lista janelas pelo `win-audio.exe --windows <pid>`, não pelo `desktopCapturer`. O Chromium, ao enumerar, manda mensagem para cada janela — inclusive a `NvContainerWindowClass` da NVIDIA — e no Windows 10 isso trava o desktop; o desligamento fica parado nessa janela. O helper lê a classe com `GetClassName` (sem mensagem), pula `NvContainer*` e o processo `nvcontainer`, e omite o PID do próprio Electron. O id devolvido é `window:<hwnd>:0`. A lista atualiza de novo cada vez que o select ganha foco.
2. `choose(id)` confere se a janela ainda existe (`--alive`) e guarda `{ id, name }` em `pendingVideo` e `activeSource`, sem chamar `getSources`. O próximo `getDisplayMedia` não abre o seletor do sistema: `setDisplayMediaRequestHandler` devolve `pendingVideo` e zera essa variável. Sem vídeo pedido ou sem fonte, o pedido é recusado. No Windows 10, se `win-audio.exe --overlay` achar uma janela `NvContainer*`, o app desliga `AllowWgcWindowCapturer` e a captura cai no GDI. Sem essa janela, continua pelo Windows.Graphics.Capture.
3. O vídeo da janela vem desse `getDisplayMedia({ audio: false, video: true })`. O áudio não vem do Chromium.
4. `start-audio` mata qualquer captura anterior e sobe `win-audio.exe <hwnd>`. Os primeiros 8 bytes do stdout são o cabeçalho little-endian: `sampleRate` u32, `channels` u16, `bitsPerSample` u16. O resto é PCM contínuo. Só frames inteiros (amostra × canais) seguem adiante. Se o cabeçalho não chegar em 2,5 s, a promise resolve `null` e a página mostra "Sem áudio da janela".
5. O processo principal converte o PCM para `Float32Array` em [-1, 1] (Float32 copiado, Int16 dividido por 32768) e envia `{ channels, samples }` no canal `audio-chunk`. `generation` sobe a cada `stopAudio`; pedaços do processo antigo são descartados.
6. A página abre um `AudioContext` na taxa da captura, carrega `/pcm-worklet.js` e liga o `AudioWorkletNode` `pcm-player` a um `MediaStreamDestination`. Enquanto o worklet não abre, os pedaços ficam numa fila. Se a taxa do contexto diferir da captura, `resample` interpola o PCM. O worklet guarda cerca de 60 ms (teto 120 ms; acima disso descarta o mais antigo até o alvo), duplica mono em estéreo e, se a fila passar do alvo, come um quadro extra por bloco. O ganho até os alto-falantes locais é 0. Essa faixa entra no mesmo `MediaStream` do vídeo, então o WebRTC e a Kick recebem o áudio da janela. `offAudio` só tira o listener; `stopAudio` mata o processo.

`win-audio.exe` ativa `VAD\Process_Loopback` (WASAPI) no PID da janela, modo árvore de processos, formato pedido 48 kHz, estéreo, 16-bit, com `AUDCLNT_STREAMFLAGS_LOOPBACK`, `EVENTCALLBACK` e `AUTOCONVERTPCM`. Janela de `ApplicationFrameHost` (apps da Microsoft Store) usa o PID do filho. Flags de silêncio viram zeros. `--self` captura o próprio processo. `--pid` imprime HWND e PID. Erros vão para stderr como `passo 0xHHHHHHHH`. Se o stdout fechar, o processo termina com 0.

`before-quit` mata o capturador e o FFmpeg da Kick. Fechar a única janela encerra o app.

## Convenções ao editar

- CommonJS (`require`). Aspas simples, indentação de 4 espaços, linha até 160. Funções no estilo expressão (`useConsistentFunctionStyle`). O Biome formata e organiza imports/chaves ao salvar (`.vscode/settings.json`, `biome.json`).
- Comentários em português, no mesmo tom dos arquivos: o que a função faz e a restrição que não é óbvia.
- Não colocar segredo, chave da Kick ou TURN no código nem nesta documentação. A URL e a chave RTMPS ficam em `electron/env.json`. A URL do stream do Electron é `VDZ_URL` em `electron/main.js` (`https://zany-lightgray-dinosaur-44.hostingersite.com/stream?version=` mais a versão do `electron/package.json`).
- `server.js` exporta `{ listen, close }`. Rodar o arquivo direto escuta a porta 3000; quem importa chama `listen()`.
- Não editar `public/vdz_*.exe` como código. Instalador, `win-audio.exe` e o FFmpeg empacotado são gerados.
- O protocolo não tem autenticação nem sala além do nome. Dois transmissores não compartilham o mesmo nome. Um nome é público para quem alcança o servidor.
