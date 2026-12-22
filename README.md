# vdz

Transmissão ao vivo de uma janela do Windows para o navegador. O vídeo e o áudio vão direto de quem transmite para quem assiste (WebRTC). O servidor só entrega as páginas e encaminha as mensagens que abrem essa conexão. Ele não recebe nem reenvia a mídia.

No app Electron, a mesma captura pode ir ao mesmo tempo para a Kick.

Versão atual: **2.8.0**. Interface em português.

## Requisitos

- [Node.js](https://nodejs.org/) com npm.
- Para transmitir pelo app: Windows, com o .NET Framework 4.x (o `csc.exe` que já vem em `Framework64\v4.0.30319`). Não há SDK à parte.
- Quem assiste só precisa de um navegador com WebRTC.
- Para a Kick no app: `electron/env.json` com `RTMPS_URL` e `RTMPS_KEY`. O modelo é `electron/env.example.json`. Esse JSON fica fora do git.

Não há servidor TURN. Quem estiver atrás de NAT simétrico pode não conectar. Os STUN usados estão em `public/common.js` (Google e Cloudflare).

## Como rodar

```bash
npm install
npm start
```

A raiz do repositório é o pacote Node do servidor. O app Electron tem o próprio `package.json` em `electron/`.

`npm start` sobe um servidor local em `http://localhost:3000` (`PORT` no ambiente troca a porta). Com ele no ar:

- **Assistir** — abra `http://localhost:3000`. A página inicial é um mosaico de até quatro listas. Cada nome abre o player em `/video?id=<nome>`.
- **Transmitir no navegador** — abra `http://localhost:3000/stream`. A captura usa o seletor do próprio browser (`getDisplayMedia`), com áudio do sistema se o browser oferecer. A saída simultânea para a Kick fica no app.

Em `electron/`, `npm install` e `node build-audio.js` compilam `win-audio.exe` se o fonte em C# estiver mais novo. `npx electron .` abre o Electron. Essa janela carrega `https://zany-lightgray-dinosaur-44.hostingersite.com/stream?version=2.8.0` (`VDZ_URL` em `electron/main.js`). No app, o vídeo é a janela escolhida e o áudio é o loopback WASAPI do processo dessa janela. Quem assiste essa live abre o mesmo host, `https://zany-lightgray-dinosaur-44.hostingersite.com`.

Em `electron/`, `npm run build` gera o instalador NSIS `vdz_2.8.0.exe` em `dist/` (um clique, por usuário, atalho "vdz", idioma pt-BR). O executável nativo entra em `resources/win-audio.exe`. O FFmpeg de `ffmpeg-static` entra em `resources/ffmpeg.exe`. O app de desenvolvimento e o empacotado usam a mesma URL de produção.

## Uso

1. Quem transmite escolhe a janela, um nome e a qualidade, e entra no ar. O nome vira o id da live: só `[a-z0-9]`, no máximo 40 caracteres. Dois transmissores não compartilham o mesmo nome.
2. Quem assiste vê o nome na lista e abre o player. O vídeo começa mudo para o autoplay passar. O volume vai de 0 a 100% e é o `volume` do `<video>`. Os controles aparecem com o mouse sobre o vídeo.
3. Parar o compartilhamento encerra a live. Quem estava assistindo volta para a lista.

Qualidade na transmissão: 720p ou 480p, 60 ou 30 fps, 5 ou 10 Mb. O padrão é 720p, 60 fps, 10 Mb. Resolução, fps e bitrate podem mudar com a live no ar. Nome, janela e o destino da Kick ficam travados até parar.

No app, o checkbox **Transmitir simultaneamente na Kick** manda a mesma captura para o ingest RTMPS. A página grava WebM; o FFmpeg do app converte para H.264/AAC e publica com a URL e a chave de `electron/env.json`. A live no vdz e a da Kick começam juntas e param juntas. Falha na Kick encerra só essa saída; quem assiste pelo vdz continua.

No Electron, `/list` e `/video` redirecionam para `/update`. A tela de transmissão só continua se `?version=` for exatamente `2.8.0`. O botão de download, na atualização e em cada quadro da lista, baixa o instalador no GitHub Releases: `https://github.com/brandaorodrigo/vdz/releases/download/2.8.0/vdz_2.8.0.exe`.

Quem assiste chama `GET /ping` ao abrir o player e de novo a cada 1 minuto. Quem transmite chama no mesmo intervalo só enquanto a live está no ar. A resposta é `204`, para o host não dormir por inatividade.

## Páginas

| Rota         | Papel                                         |
| ------------ | --------------------------------------------- |
| `/`          | Mosaico de 1 a 4 listas                       |
| `/list`      | Quem está no ar                               |
| `/video?id=` | Player de uma live                            |
| `/stream`    | Captura, prévia, ofertas WebRTC e saída Kick  |
| `/update`    | Pede para baixar o instalador da versão atual |
| `/ping`      | Keep-alive vazio                              |

A versão do app está em `electron/package.json`, na checagem de `public/stream.html` e nas URLs de download de `public/list.html` e `public/update.html`. O `package.json` da raiz acompanha a mesma versão. Ao mudar a versão, esses lugares precisam acompanhar.

## O que cada arquivo faz

| Arquivo                                        | Papel                                                                                                      |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `server.js`                                    | HTTP estático e WebSocket na mesma porta. Exporta `{ listen, close }`; rodado direto, escuta a porta 3000. |
| `public/index.html`, `list.html`, `video.html` | Mosaico, lista e player                                                                                    |
| `public/stream.html`                           | Transmissão no vdz e, no app, saída simultânea para a Kick                                                 |
| `public/common.js`                             | Servidores STUN e `showError`                                                                              |
| `public/pcm-worklet.js`                        | Toca o PCM da janela no `MediaStream` enviado                                                              |
| `public/styles.css`                            | CSS em uso                                                                                                 |
| `electron/package.json`                        | Pacote npm do app Electron                                                                                 |
| `electron/main.js`, `preload.js`               | Janela Electron, escolha da fonte, PCM e FFmpeg da Kick                                                    |
| `electron/win-audio.cs`                        | Loopback WASAPI do processo da janela                                                                      |
| `electron/env.json`                            | URL RTMPS e chave da Kick (local)                                                                          |

O protocolo não tem autenticação nem sala além do nome. Um nome é público para quem alcança o servidor.
