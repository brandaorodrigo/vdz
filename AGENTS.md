# vdz

Transmissão ao vivo de uma janela do Windows para o navegador. O vídeo e o áudio vão direto de quem transmite para quem assiste (WebRTC). Quando a conexão direta falha, a mídia passa por um TURN externo, se ele estiver configurado. O servidor só entrega as páginas e encaminha as mensagens que abrem essa conexão. Ele não recebe nem reenvia a mídia.

Versão atual: **2.11.0**. O app se atualiza sozinho a partir dela. Interface e comentários em português.

## Como rodar

O servidor Node e as páginas vivem em `node/`, e o app Electron em `electron/`, cada um com o próprio `package.json`. O `package.json` da raiz só traz o Biome.

- Em `node/`, `npm install` e `npm start` sobem só o servidor em `http://localhost:3000` (`node server.js`; `PORT` no ambiente troca a porta). Serve para assistir e transmitir pelo navegador, contra esse servidor.
- Em `electron/`, `npm install` e `node build-audio.js` compilam `electron/win-audio.exe` se o `.cs` estiver mais novo. `npx electron .` abre o Electron. A janela carrega `VDZ_URL` em `electron/main.js`: `https://zany-lightgray-dinosaur-44.hostingersite.com/stream?version=<versão do app>`. Edição em `node/public/` vale no servidor local; o Electron aponta para produção.
- Em `electron/`, `npm run build` faz o mesmo build do capturador e gera o instalador NSIS `vdz_<versão>.exe` em `dist/` (um clique, por usuário, atalho "vdz", idioma pt-BR). O executável nativo entra em `resources/win-audio.exe`. O mesmo build gera o `.blockmap` e o `latest.yml` do atualizador, e não publica nada (`--publish never`).

O compilador é o `csc.exe` do .NET Framework 4.x que já vem no Windows (`Framework64\v4.0.30319`). Não há SDK à parte. `electron/win-audio.exe` está no git; o fonte é o `.cs`.

`VDZ_URL` fica antes de `open()`. O app de desenvolvimento e o empacotado usam a mesma URL de produção.

`electron/env.json` só existia para a Kick, até a 2.11.0. O app não o lê mais. Ele segue no `.gitignore` e fora do instalador (`!env.json` em `build.files`), porque pode ter sobrado em algum computador.

O TURN é escolhido pelas variáveis de ambiente do servidor Node, nesta ordem:

1. Credencial fixa (ExpressTURN): `TURN_SERVER`, `TURN_USERNAME` e `TURN_PASSWORD`, as três preenchidas.
2. Cloudflare: `TURN_KEY_ID` e `TURN_KEY_API_TOKEN`. Pede Node 18 ou mais novo, pelo `fetch` nativo.
3. Sem nenhuma delas, só STUN.

## Peças

| Peça                     | Arquivo                                          | Papel                                             |
| ------------------------ | ------------------------------------------------ | ------------------------------------------------- |
| Sinalização              | `node/server.js`                                 | HTTP estático, WebSocket e credenciais do TURN    |
| Quem assiste             | `index.html`, `list.html`, `video.html`          | Mosaico, lista de lives e player                  |
| Quem transmite           | `node/public/stream.html`                        | Captura, prévia, ofertas WebRTC e aviso de versão |
| Compartilhado no browser | `node/public/common.js`                          | STUN de reserva, `logPath` e `showError`          |
| PCM da janela            | `node/public/pcm-worklet.js`                     | AudioWorklet que toca o PCM no `MediaStream`      |
| App de captura           | `electron/package.json`, `main.js`, `preload.js` | Pacote Electron, janela, fonte, PCM e atualizador |
| Áudio da janela          | `electron/win-audio.cs`                          | Loopback WASAPI do processo da janela             |
| Visual                   | `node/public/styles.css`                         | Único CSS em uso                                  |

Todas as páginas ficam em `node/public/`.

## Páginas

O Express entrega cada HTML numa rota fixa. `express.static` serve o resto de `node/public/` com `index: false`, para um `index.html` solto não tomar o lugar de `/`.

- `GET /` — `index.html`. Mosaico de 1 a 4 quadros. Cada quadro abre `/list`. A barra (menos, mais, tela cheia) aparece com o mouse e some após 3 s parado. O mouse dentro do iframe não borbulha: cada quadro registra `mousemove` no próprio documento. `mouseleave` espera 200 ms, porque cruzar para a barra também dispara esse evento. Quadro que sai do mosaico troca o `src` por `about:blank`, para o socket e o WebRTC daquele iframe fecharem.
- `GET /list` — lista de quem está no ar. Cada nome abre `/video?id=<nome>`. No Electron, redireciona para `/update`. O botão de download aparece em todo quadro e baixa `https://github.com/brandaorodrigo/vdz/releases/download/<versão>/vdz_<versão>.exe`.
- `GET /video` — player de uma live WebRTC. No Electron, também vai para `/update`. `?relay=1` usa `iceTransportPolicy: 'relay'` e recusa o caminho direto; serve só para testar o TURN. Sem TURN disponível, essa URL fica na tela vazia.
- `GET /stream` — tela de transmissão. No Electron, continua só se `?version=` for a versão mínima (`minVersion`, hoje `2.11.0`) ou maior, comparando número por número. Versão menor, ausente ou fora do formato `x.y.z` vai para `/update`.
- `GET /update` — no app com atualizador, mostra o progresso e reinicia ao terminar. No app antigo, em erro ou sem versão nova, pede para baixar o mesmo instalador no GitHub Releases.
- `GET /ping` — `204` vazio. `/video` chama ao abrir e de novo a cada 1 minuto. `/stream` chama no mesmo intervalo só enquanto a live VDZ está no ar (`stayAwake`). Serve para o host não dormir.

A versão do app está em `electron/package.json` (o Electron manda `app.getVersion()` na query) e nas URLs de `node/public/list.html` e `node/public/update.html`. O `package.json` da raiz e o de `node/` acompanham a mesma versão. Ao mudar a versão, esses lugares precisam acompanhar. `minVersion`, em `node/public/stream.html`, só sobe quando a página depender de algo que o app antigo não tem. O instalador gerado se chama `vdz_<versão>.exe` e o link aponta para o asset dessa tag no GitHub Releases.

## Papéis no WebSocket

Cada socket assume um papel uma vez. Mensagem que não é JSON é ignorada. O socket só envia se `readyState === 1`.

A hospedagem corta WebSocket parado por cerca de 60 s. Sem o socket de quem transmite, o servidor tira a live do ar e o nome some da lista; quem já assistia continua no WebRTC até o peer cair. O servidor manda ping a cada 25 s e encerra o socket que não devolve pong no ciclo seguinte. As páginas também mandam `{ type: 'ping' }` no mesmo intervalo; o servidor ignora esse tipo. `/list`, `/stream` e `/video` reabrem o socket se ele cair; `/stream` volta a mandar `broadcaster` se a live ainda estiver no ar; `/video` volta a mandar `watcher`.

Estado no servidor:

- `broadcasters`: nome → socket de quem transmite. O id da live **é** o nome.
- `watchers`: id numérico crescente → socket de quem assiste. Cada um guarda `broadcasterId` e os `iceServers` que recebeu do servidor. Sai do mapa ao cair ou quando a live acaba.
- `lobbies`: sockets da lista, que não assistem nem transmitem.
- `nextId`: próximo id de espectador, a partir de 1.

Nome válido: `readName` deixa só `[a-z0-9]`, no máximo 40 caracteres. Vazio responde `need-name`. Nome já em `broadcasters` responde `name-taken`. A página aplica a mesma limpeza no input.

### Mensagens

Cliente → servidor:

| `type`        | Quem                                     | Efeito                                                                       |
| ------------- | ---------------------------------------- | ---------------------------------------------------------------------------- |
| `broadcaster` | página `/stream`, com `name`             | entra no ar e publica a lista                                                |
| `stop`        | broadcaster                              | sai do ar, avisa os watchers e publica a lista                               |
| `lobby`       | `/list`                                  | passa a receber `{ type: 'online', list }` na hora e a cada mudança          |
| `watcher`     | `/video`, com `id`                       | se a live existe, pede ao transmissor `{ type: 'watcher', id, iceServers? }` |
| `offer`       | broadcaster, com `id` do watcher e `sdp` | encaminha ao watcher, com `id` do broadcaster e `iceServers?`                |
| `answer`      | watcher, com `id` do broadcaster e `sdp` | só se `id` for a live que ele escolheu                                       |
| `candidate`   | os dois, com `id` do outro lado          | mesmo filtro de papel e de id                                                |

Servidor → cliente, além do encaminhamento: `online` (`{ id, name }[]`), `need-name`, `name-taken`, `gone` (watcher pediu uma live que não existe), `stop` (a live acabou), `watcher-gone` (o espectador caiu; o transmissor fecha só aquele `RTCPeerConnection`).

`iceServers` só aparece em `watcher` e `offer` quando há TURN. O valor é sempre o do servidor; o que o cliente mandar nesse campo é descartado.

Ao cair a conexão: broadcaster encerra a live; lobby sai do conjunto; watcher é removido e o transmissor recebe `watcher-gone`, se já tinha recebido o `watcher`.

`list` de `online` é `{ id, name }`. Na prática os dois são o nome. A lista ainda filtra ids com `/^[a-z0-9]+$/`.

## WebRTC

As páginas usam os `iceServers` que o servidor manda. Na falta deles, usam `window.iceServers`, de `common.js`: um STUN do Google e um da Cloudflare. Só com STUN, quem estiver atrás de NAT simétrico pode não conectar.

Ao conectar, `logPath` escreve no console dos dois lados se o caminho é direto ou relay, e de novo se o navegador trocar de caminho. Mostra só o tipo dos candidatos, sem endereço.

A hospedagem manda o navegador guardar os `.js` por 7 dias. Ao mudar `common.js`, suba o `?v=` do `<script>` em `stream.html` e `video.html`. O `.css` segue a mesma regra: `stream.html` e `update.html` pedem `styles.css?v=`.

### TURN

`readIceServers` escolhe a lista de cada espectador que pede uma live no ar. Transmissor e espectador recebem a mesma. Não há rota HTTP para isso.

Com a credencial fixa, `readFixedTurn` monta a lista uma vez, ao subir o servidor. Trocar a variável pede reiniciar.

- `TURN_SERVER` aceita `host`, `host:porta` e o endereço com `turn:`, `turns:` e `?transport=`. Sem porta, vale 3478 (5349 com `turns:`). Espaços e um par de aspas em volta são tirados das três variáveis.
- A lista leva `turn:` por UDP e TCP, ou só TCP com `turns:`, e os mesmos STUN de `common.js`, que ela substitui nas páginas.
- Faltando parte das três, o log diz os nomes que faltam e vale a próxima opção. Com `TURN_SERVER` inválido, o log avisa e fica só STUN, mesmo com a Cloudflare configurada.
- Não há espera nem limite de pedidos.
- A senha fixa vai para o navegador de quem assiste e de quem transmite, e não vence. Como o protocolo não tem autenticação, conte que qualquer pessoa que alcance o site consegue lê-la.

Sem a credencial fixa, o servidor pede à Cloudflare uma credencial de 24 h por espectador:

- A espera vai até 3 s. Sem as variáveis, com erro, com demora ou acima do limite, a live segue só com STUN e as mensagens saem sem `iceServers`.
- O espectador entra em `watchers` antes da espera, para receber o `stop` na hora. Depois dela, `startWatcher` confere se ele segue conectado e se a live ainda é do mesmo socket.
- Limite de pedidos em 10 minutos: 100 por IP e 300 no total. Cada socket pede no máximo uma credencial, porque só assume o papel de espectador uma vez. Passar do limite não recusa ninguém.
- O IP é o último de `X-Forwarded-For`, porque os anteriores o cliente pode inventar. Atrás da hospedagem esse IP pode ser comum a várias pessoas, por isso o limite é folgado e existe o total.
- O log leva só o status HTTP ou o nome do erro, nunca a mensagem: a do `fetch` pode conter o token.

Fluxo de uma live:

1. `/stream` captura a mídia, mostra a prévia muda e envia `broadcaster`.
2. `/list` já está como `lobby` e redesenha quando chega `online`.
3. `/video?id=` envia `watcher`. O servidor escolhe os `iceServers` e manda `watcher` ao transmissor com um id numérico.
4. O transmissor cria um `RTCPeerConnection` só para esse id, adiciona a faixa de vídeo e, se houver, a de áudio, gera a offer e manda `offer`.
5. O espectador responde com `answer`. Candidatos ICE que chegaram cedo ficam numa fila até existir `remoteDescription`.
6. `ontrack` no espectador joga o `MediaStream` no `<video>`. O vídeo começa mudo para o autoplay passar. A barra de volume (0–100%) escreve em `video.volume`; volume 0 também deixa `muted`. Os controles aparecem com o mouse sobre o vídeo e somem após 3 s parado. O botão de sair e os tipos `gone` / `stop` voltam para `/list`. `connectionState === 'failed'` na primeira conexão, sem nenhum quadro ainda, mostra uma mensagem por 4 s antes de voltar; o botão de sair, `gone` e `stop` cortam essa espera. O `<video>` é esvaziado e removido antes da troca, para o último quadro não ficar por cima da lista. `gone` e `stop` são tratados na hora, fora da fila. `mute` da faixa por 2 s, o fim da faixa, `failed`, `disconnected` por 1,5 s, ou quadro parado por 8 s com a conexão `connected`, fecha o socket e pede a live de novo; o último quadro fica na tela até a faixa nova. O prazo de quadro parado usa `framesDecoded`, `totalVideoFrames` e `requestVideoFrameCallback`. A primeira espera, ainda sem quadro, vai a 15 s. Aba oculta não conta esse prazo. Sem nenhum quadro depois de 3 tentativas, cai na falha de conexão. Se já havia quadro, continua tentando: `stop` ou `gone` é que tiram da live.

No transmissor, as mensagens WebSocket são aplicadas em série (`chain`). No espectador também, menos `gone` e `stop`.

Qualidade (selects em `/stream`: 720p ou 480p, 60 ou 30 fps; padrão 720p, 60 fps). O bitrate é fixo: `minBitrate` 1 Mb e `maxBitrate` 5 Mb.

- `readQuality` lê resolução e fps.
- `applyConstraints` pede isso à faixa de vídeo.
- `setParameters` em cada sender de vídeo fixa `minBitrate` em 1 Mb, `maxBitrate` em 5 Mb, `maxFramerate` e `scaleResolutionDownBy` se a captura vier maior que o pedido.
- Mudanças entram numa fila (`qualityChain`) para não se atropelarem. Nome e janela ficam travados no ar; resolução e fps continuam mudando no WebRTC. O mesmo botão começa e para. Parar manda `stop` antes de fechar os peer connections. O reload da página espera esse envio sair; no mesmo instante o socket fecha e quem assiste não recebe o `stop`. Parar o compartilhamento no navegador também chama `stopAll`.

## Atualização do app

O `electron-updater` 6 (par do `electron-builder` 26; não misturar com a geração 7/27) lê a release mais recente do GitHub. O endereço vem de `build.publish` em `electron/package.json`. As tags não têm `v`. Não mudar `appId`, `name` nem `productName`: o Windows trataria como outro programa.

No processo principal, só com `app.isPackaged`:

- `checkUpdate` procura ao abrir e quando uma live termina, e baixa em segundo plano. Falha só muda o estado para `error`; o app segue igual.
- `update` guarda `{ state, percent, version }`. `state` é `off`, `checking`, `none`, `downloading`, `ready` ou `error`.
- `live` diz se a página está no ar. Recarregar, trocar de página ou cair zera esse valor, porque a página não teria como avisar.
- `install-update` devolve `false` sem download pronto ou com live no ar, mesmo que a página peça. Antes de instalar, `endHelpers` encerra todo `win-audio.exe`, que travaria a troca do arquivo.
- Fechar o app com o download pronto instala em silêncio.

A ponte tem `onUpdate`, `setLive` e `installUpdate`. O app 2.11.0 não tem nenhum dos três: as páginas conferem cada método antes de usar.

- `/stream` mostra "Atualização pronta" e **Reiniciar e atualizar** só fora do ar e sem captura aberta.
- `/update` instala sozinho uma vez por versão (`update-tried` no `localStorage`). Se a mesma versão voltar para lá, mostra os botões em vez de reiniciar de novo.

### Release

1. Subir a versão nos lugares citados em Páginas e rodar `npm run build` em `electron/`.
2. Criar a release no GitHub com a tag igual à versão, sem `v`, como a mais recente (nem rascunho, nem pré-lançamento).
3. Anexar `vdz_<versão>.exe`, `vdz_<versão>.exe.blockmap` e `latest.yml` do mesmo build. Sem o `latest.yml`, ninguém recebe a atualização. Com o `.exe` de outro build, o hash não confere.
4. Só depois publicar as páginas, que apontam para esse instalador.

A release 2.11.0 fica no ar como retorno. Ela não tem atualizador, então quem volta para ela fica nela. `MIGRACAO-TURN.md` explica a volta.

## Captura no Electron

A janela é 400×700, sem menu, sem redimensionar, fundo preto, oculta até `ready-to-show`. `backgroundThrottling: false` para o stream não pausar sem foco. `contextIsolation` e `sandbox` ligados, sem Node na página. A página só vê `window.vdz`, exposto por `preload.js`. O ícone da janela e o do instalador são `electron/icon.png`.

Em `/stream`, `desktop()` trata `window.vdz` como API nativa só se existirem `choose` e `windows`. No navegador, `<img id="vdz">` ocupa `window.vdz`; nesse caso a captura é `getDisplayMedia({ audio: true, video })`, com o seletor do próprio browser.

No app:

1. `windows` lista janelas pelo `win-audio.exe --windows <pid>`, não pelo `desktopCapturer`. O Chromium, ao enumerar, manda mensagem para cada janela — inclusive a `NvContainerWindowClass` da NVIDIA — e no Windows 10 isso trava o desktop; o desligamento fica parado nessa janela. O helper lê a classe com `GetClassName` (sem mensagem), pula `NvContainer*` e o processo `nvcontainer`, e omite o PID do próprio Electron. O id devolvido é `window:<hwnd>:0`. A lista atualiza de novo cada vez que o select ganha foco.
2. `choose(id)` confere se a janela ainda existe (`--alive`) e guarda `{ id, name }` em `pendingVideo` e `activeSource`, sem chamar `getSources`. O próximo `getDisplayMedia` não abre o seletor do sistema: `setDisplayMediaRequestHandler` devolve `pendingVideo` e zera essa variável. Sem vídeo pedido ou sem fonte, o pedido é recusado. No Windows 10, se `win-audio.exe --overlay` achar uma janela `NvContainer*`, o app desliga `AllowWgcWindowCapturer` e a captura cai no GDI. Sem essa janela, continua pelo Windows.Graphics.Capture.
3. O vídeo da janela vem desse `getDisplayMedia({ audio: false, video: true })`. O áudio não vem do Chromium.
4. `start-audio` mata qualquer captura anterior e sobe `win-audio.exe <hwnd>`. Os primeiros 8 bytes do stdout são o cabeçalho little-endian: `sampleRate` u32, `channels` u16, `bitsPerSample` u16. O resto é PCM contínuo. Só frames inteiros (amostra × canais) seguem adiante. Se o cabeçalho não chegar em 2,5 s, a promise resolve `null` e a página mostra "Sem áudio da janela".
5. O processo principal converte o PCM para `Float32Array` em [-1, 1] (Float32 copiado, Int16 dividido por 32768) e envia `{ channels, samples }` no canal `audio-chunk`. `generation` sobe a cada `stopAudio`; pedaços do processo antigo são descartados.
6. A página abre um `AudioContext` na taxa da captura, carrega `/pcm-worklet.js` e liga o `AudioWorkletNode` `pcm-player` a um `MediaStreamDestination`. Enquanto o worklet não abre, os pedaços ficam numa fila. Se a taxa do contexto diferir da captura, `resample` interpola o PCM. O worklet guarda cerca de 60 ms (teto 120 ms; acima disso descarta o mais antigo até o alvo), duplica mono em estéreo e, se a fila passar do alvo, come um quadro extra por bloco. O ganho até os alto-falantes locais é 0. Essa faixa entra no mesmo `MediaStream` do vídeo, então o WebRTC recebe o áudio da janela. `offAudio` só tira o listener; `stopAudio` mata o processo.

`win-audio.exe` ativa `VAD\Process_Loopback` (WASAPI) no PID da janela, modo árvore de processos, formato pedido 48 kHz, estéreo, 16-bit, com `AUDCLNT_STREAMFLAGS_LOOPBACK`, `EVENTCALLBACK` e `AUTOCONVERTPCM`. Janela de `ApplicationFrameHost` (apps da Microsoft Store) usa o PID do filho. Flags de silêncio viram zeros. `--self` captura o próprio processo. `--pid` imprime HWND e PID. Erros vão para stderr como `passo 0xHHHHHHHH`. Se o stdout fechar, o processo termina com 0.

`before-quit` mata todo `win-audio.exe` em execução. Fechar a única janela encerra o app.

## Convenções ao editar

- CommonJS (`require`). Aspas simples, indentação de 4 espaços, linha até 160. Funções no estilo expressão (`useConsistentFunctionStyle`). O Biome formata e organiza imports/chaves ao salvar (`.vscode/settings.json`, `biome.json`).
- Comentários em português, no mesmo tom dos arquivos: o que a função faz e a restrição que não é óbvia.
- Não colocar segredo nem credencial do TURN no código nem nesta documentação. As credenciais do TURN ficam só nas variáveis de ambiente do servidor. A URL do stream do Electron é `VDZ_URL` em `electron/main.js` (`https://zany-lightgray-dinosaur-44.hostingersite.com/stream?version=` mais a versão do `electron/package.json`).
- `node/server.js` exporta `{ listen, close }`. Rodar o arquivo direto escuta a porta 3000; quem importa chama `listen()`.
- Não editar `node/public/vdz_*.exe` como código. Instalador e `win-audio.exe` são gerados.
- O protocolo não tem autenticação nem sala além do nome. Dois transmissores não compartilham o mesmo nome. Um nome é público para quem alcança o servidor.
