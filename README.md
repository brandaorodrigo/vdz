# vdz

Transmissão ao vivo de uma janela do Windows para o navegador. O vídeo e o áudio vão direto de quem transmite para quem assiste (WebRTC). Quando a conexão direta falha, a mídia passa pelo TURN. O servidor só entrega as páginas e encaminha as mensagens que abrem essa conexão. Ele não recebe nem reenvia a mídia.

Versão atual: **2.12.2**. Interface em português.

## Requisitos

- [Node.js](https://nodejs.org/) com npm.
- Para transmitir pelo app: Windows, com o .NET Framework 4.x (o `csc.exe` que já vem em `Framework64\v4.0.30319`). Não há SDK à parte.
- Quem assiste só precisa de um navegador com WebRTC.

O TURN entra quando a conexão direta falha. Ele é ligado por variáveis de ambiente do servidor: `TURN_SERVER`, `TURN_USERNAME` e `TURN_PASSWORD` (credencial fixa, como a do ExpressTURN) ou `TURN_KEY_ID` e `TURN_KEY_API_TOKEN` (Cloudflare). As páginas usam só a lista que o servidor manda.

## Como rodar

```bash
cd node
npm install
npm start
```

O servidor e as páginas ficam em `node/`. O app Electron tem o próprio `package.json` em `electron/`.

`npm start` sobe um servidor local em `http://localhost:3000` (`PORT` no ambiente troca a porta). Com ele no ar:

- **Assistir** — abra `http://localhost:3000`. A página inicial é um mosaico de até doze listas. Cada nome abre o player em `/video?id=<nome>`.
- **Transmitir no navegador** — abra `http://localhost:3000/stream`. Informe o nome e escolha tela, janela ou webcam. Tela e janela usam o seletor do próprio browser (`getDisplayMedia`), com áudio do sistema se o browser oferecer. A webcam manda só o vídeo. O áudio fica fora do vdz. No app, o Windows precisa permitir câmera para apps da área de trabalho.

Em `electron/`, `npm install` e `node build-audio.js` compilam `win-audio.exe` se o fonte em C# estiver mais novo. `npx electron .` abre o Electron. Essa janela carrega `https://zany-lightgray-dinosaur-44.hostingersite.com/stream?version=2.12.2` (`VDZ_URL` em `electron/main.js`). No app, o vídeo é a janela escolhida e o áudio é o loopback WASAPI do processo dessa janela. Quem assiste essa live abre o mesmo host, `https://zany-lightgray-dinosaur-44.hostingersite.com`.

Em `electron/`, `npm run build` gera o instalador NSIS `vdz_2.12.2.exe` em `dist/` (um clique, por usuário, atalho "vdz", idioma pt-BR). O executável nativo entra em `resources/win-audio.exe`. O app de desenvolvimento e o empacotado usam a mesma URL de produção.

## Uso

1. Quem transmite informa um nome, escolhe a janela ou a webcam e o FPS (15, 30 ou 60; o padrão é 60). No navegador também pode compartilhar a tela. Janela e tela saem em 720p no FPS escolhido. A webcam usa o modo da própria câmera. O nome vira o id: só `[a-z0-9]`, no máximo 40 caracteres. Dois transmissores não compartilham o mesmo nome.
2. Quem assiste vê o nome na lista e abre o player. O vídeo começa mudo para o autoplay passar. O volume vai de 0 a 100% e é o `volume` do `<video>`. Os controles aparecem com o mouse sobre o vídeo.
3. Parar o compartilhamento encerra a live. Quem estava assistindo permanece no player e tenta reconectar. Só o botão de sair volta para a lista.

No Electron, `/list` e `/video` redirecionam para `/update`. A tela de transmissão só continua se `?version=` for exatamente `2.12.2`. O botão de download, na atualização e em cada quadro da lista, baixa o instalador no GitHub Releases: `https://github.com/brandaorodrigo/vdz/releases/download/2.12.2/vdz_2.12.2.exe`.

## Páginas

| Rota         | Papel                                           |
| ------------ | ----------------------------------------------- |
| `/`          | Mosaico de 1 a 12 listas                        |
| `/list`      | Quem está no ar                                 |
| `/video?id=` | Player de uma live                              |
| `/stream`    | Nome, fonte, FPS, prévia e ofertas WebRTC       |
| `/update`    | Alerta de versão incompatível e o download      |

A versão do app está em `electron/package.json`, na checagem de `node/public/stream.html` e nas URLs de download de `node/public/list.html` e `node/public/update.html`. Os `package.json` da raiz e de `node/` acompanham a mesma versão. Ao mudar a versão, esses lugares precisam acompanhar.

Para lançar uma versão, crie a release no GitHub com a tag igual à versão, sem `v`, e anexe o `.exe` do mesmo build. Só depois publique as páginas.

## O que cada arquivo faz

`server.js` e `public/` ficam em `node/`.

| Arquivo                                        | Papel                                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `server.js`                                    | HTTP estático, WebSocket e credenciais do TURN. Escuta a porta 3000; `PORT` no ambiente troca a porta. |
| `public/index.html`, `list.html`, `video.html` | Mosaico, lista e player                                                                                |
| `public/stream.html`                           | Transmissão e, no app, a checagem da versão                                                            |
| `public/common.js`                             | Nome da live, erro na tela e WebSocket com ping                                                        |
| `public/pcm-worklet.js`                        | Toca o PCM da janela no `MediaStream` enviado                                                          |
| `public/styles.css`                            | CSS em uso                                                                                             |
| `electron/package.json`                        | Pacote npm do app Electron                                                                             |
| `electron/main.js`, `preload.js`               | Janela Electron, escolha da fonte e PCM                                                                |
| `electron/win-audio.cs`                        | Loopback WASAPI do processo da janela                                                                  |

O protocolo não tem autenticação nem sala além do nome. Um nome é público para quem alcança o servidor.
