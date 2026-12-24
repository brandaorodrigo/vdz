# vdz

Transmissão ao vivo de uma janela do Windows para o navegador. O vídeo e o áudio vão direto de quem transmite para quem assiste (WebRTC). O servidor só entrega as páginas e encaminha as mensagens que abrem essa conexão. Ele não recebe nem reenvia a mídia.

Versão atual: **2.10.0**. Interface em português.

## Requisitos

- [Node.js](https://nodejs.org/) com npm.
- Para transmitir pelo app: Windows, com o .NET Framework 4.x (o `csc.exe` que já vem em `Framework64\v4.0.30319`). Não há SDK à parte.
- Quem assiste só precisa de um navegador com WebRTC.

O TURN é opcional e entra só quando a conexão direta falha. Ele é ligado por variáveis de ambiente do servidor: `TURN_SERVER`, `TURN_USERNAME` e `TURN_PASSWORD` (credencial fixa, como a do ExpressTURN) ou `TURN_KEY_ID` e `TURN_KEY_API_TOKEN` (Cloudflare). Sem elas, valem só os STUN de `node/public/common.js` (Google e Cloudflare), e quem estiver atrás de NAT simétrico pode não conectar.

## Como rodar

```bash
cd node
npm install
npm start
```

O servidor e as páginas ficam em `node/`. O app Electron tem o próprio `package.json` em `electron/`.

`npm start` sobe um servidor local em `http://localhost:3000` (`PORT` no ambiente troca a porta). Com ele no ar:

- **Assistir** — abra `http://localhost:3000`. A página inicial é um mosaico de até quatro listas. Cada nome abre o player em `/video?id=<nome>`.
- **Transmitir no navegador** — abra `http://localhost:3000/stream`. A captura usa o seletor do próprio browser (`getDisplayMedia`), com áudio do sistema se o browser oferecer.

Em `electron/`, `npm install` e `node build-audio.js` compilam `win-audio.exe` se o fonte em C# estiver mais novo. `npx electron .` abre o Electron. Essa janela carrega `https://zany-lightgray-dinosaur-44.hostingersite.com/stream?version=2.10.0` (`VDZ_URL` em `electron/main.js`). No app, o vídeo é a janela escolhida e o áudio é o loopback WASAPI do processo dessa janela. Quem assiste essa live abre o mesmo host, `https://zany-lightgray-dinosaur-44.hostingersite.com`.

Em `electron/`, `npm run build` gera o instalador NSIS `vdz_2.10.0.exe` em `dist/` (um clique, por usuário, atalho "vdz", idioma pt-BR). O executável nativo entra em `resources/win-audio.exe`. O build também gera `vdz_2.10.0.exe.blockmap` e `latest.yml`, e não publica nada. O app de desenvolvimento e o empacotado usam a mesma URL de produção.

## Uso

1. Quem transmite escolhe a janela, um nome e a qualidade, e entra no ar. O nome vira o id da live: só `[a-z0-9]`, no máximo 40 caracteres. Dois transmissores não compartilham o mesmo nome.
2. Quem assiste vê o nome na lista e abre o player. O vídeo começa mudo para o autoplay passar. O volume vai de 0 a 100% e é o `volume` do `<video>`. Os controles aparecem com o mouse sobre o vídeo.
3. Parar o compartilhamento encerra a live. Quem estava assistindo volta para a lista.

Qualidade na transmissão: 720p ou 480p, 60 ou 30 fps. O padrão é 720p e 60 fps. O bitrate fica entre 1 Mb e 5 Mb. Resolução e fps podem mudar com a live no ar. Nome e janela ficam travados até parar.

A partir da 2.10.0, o app se atualiza sozinho. Ele procura versão nova no GitHub Releases ao abrir e quando uma live termina, e baixa em segundo plano. Fora do ar aparece **Reiniciar e atualizar**. Se a pessoa ignorar, a versão nova é instalada ao fechar o app. Nada é instalado durante uma live. Da 2.8.0 para a 2.10.0 é preciso instalar na mão.

No Electron, `/list` e `/video` redirecionam para `/update`. A tela de transmissão só continua se `?version=` for `2.8.0` ou maior. O botão de download, na atualização e em cada quadro da lista, baixa o instalador no GitHub Releases: `https://github.com/brandaorodrigo/vdz/releases/download/2.10.0/vdz_2.10.0.exe`.

Quem assiste chama `GET /ping` ao abrir o player e de novo a cada 1 minuto. Quem transmite chama no mesmo intervalo só enquanto a live está no ar. A resposta é `204`, para o host não dormir por inatividade.

## Páginas

| Rota         | Papel                                         |
| ------------ | --------------------------------------------- |
| `/`          | Mosaico de 1 a 4 listas                       |
| `/list`      | Quem está no ar                               |
| `/video?id=` | Player de uma live                            |
| `/stream`    | Captura, prévia e ofertas WebRTC              |
| `/update`    | Atualiza o app ou pede o download manual      |
| `/ping`      | Keep-alive vazio                              |

A versão do app está em `electron/package.json`, nas URLs de download de `node/public/list.html` e `node/public/update.html`, e nos `package.json` da raiz e de `node/`. Ao mudar a versão, esses lugares precisam acompanhar.

Para lançar uma versão, crie a release no GitHub com a tag igual à versão, sem `v`, e anexe o `.exe`, o `.exe.blockmap` e o `latest.yml` do mesmo build. Só depois publique as páginas.

## O que cada arquivo faz

`server.js` e `public/` ficam em `node/`.

| Arquivo                                        | Papel                                                                                                      |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `server.js`                                    | HTTP estático e WebSocket na mesma porta. Exporta `{ listen, close }`; rodado direto, escuta a porta 3000. |
| `public/index.html`, `list.html`, `video.html` | Mosaico, lista e player                                                                                    |
| `public/stream.html`                           | Transmissão e, no app, aviso de versão nova                                                                |
| `public/common.js`                             | Servidores STUN e `showError`                                                                              |
| `public/pcm-worklet.js`                        | Toca o PCM da janela no `MediaStream` enviado                                                              |
| `public/styles.css`                            | CSS em uso                                                                                                 |
| `electron/package.json`                        | Pacote npm do app Electron                                                                                 |
| `electron/main.js`, `preload.js`               | Janela Electron, escolha da fonte, PCM e atualizador                                                       |
| `electron/win-audio.cs`                        | Loopback WASAPI do processo da janela                                                                      |

O protocolo não tem autenticação nem sala além do nome. Um nome é público para quem alcança o servidor.
