const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, Menu, session } = require('electron');

// env
const RTMPS_URL = 'rtmps://fa723fc1b171.global-contribute.live-video.net:443/app';
const RTMPS_KEY = 'sk_us-west-2_WboHi2gvnkGM_ChAdbPyvi84IcgQdVO0ZWQKAKSPzqr';
const VDZ_URL = `https://vdz.onrender.com/stream?version=${app.getVersion()}`;
// const VDZ_URL = `http://localhost:3000/stream?version=${app.getVersion()}`;

// Processo principal do Electron.
// Abre a janela do stream, lista janelas do Windows e captura o áudio
// da janela escolhida via o executável nativo win-audio.exe.
// A página só fala com este processo pelos canais expostos em preload.js.

// Força a interface do Chromium (diálogos, getDisplayMedia) em português.
app.commandLine.appendSwitch('lang', 'pt-BR');

// No Windows 10, se a janela do overlay da NVIDIA estiver aberta,
// Windows.Graphics.Capture trava o desktop junto com ela e o desligamento
// fica parado em NvContainerWindowClass. Sem a flag o Chromium usa GDI.
// Sem essa janela, a captura continua pelo WGC.
const preferGdiOnNvidiaWin10 = () => {
    if (process.platform !== 'win32') {
        return;
    }
    const build = Number(os.release().split('.')[2]);
    if (!build || build >= 22000) {
        return;
    }
    const result = spawnSync(audioExe(), ['--overlay'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    if (result.error || String(result.stdout || '').trim() !== '1') {
        return;
    }
    app.commandLine.appendSwitch('disable-features', 'AllowWgcWindowCapturer');
};

preferGdiOnNvidiaWin10();

let win = null;
// Fonte de vídeo reservada para o próximo getDisplayMedia da página.
// Consumida uma vez pelo setDisplayMediaRequestHandler.
let pendingVideo = null;
// Janela escolhida cuja áudio será capturado. Independente de pendingVideo,
// que é zerado assim que o vídeo é entregue.
let activeSource = null;
// Processo filho atual do win-audio.exe, ou null se não há captura.
let capture = null;
// Processo que converte a captura local em RTMPS para a Kick.
let kickProcess = null;
let kickStopping = false;
// Identifica a captura em curso. Sobe a cada stopAudio para que trechos
// atrasados do processo antigo sejam descartados.
let generation = 0;

// Caminho do capturador nativo. No app empacotado ele vai em resources;
// em desenvolvimento fica ao lado deste arquivo.
const audioExe = () => {
    if (app.isPackaged) {
        return path.join(process.resourcesPath, 'win-audio.exe');
    }
    return path.join(__dirname, 'win-audio.exe');
};

// FFmpeg fica fora do ASAR para poder ser executado como processo nativo.
const ffmpegExe = () => {
    if (app.isPackaged) {
        return path.join(process.resourcesPath, 'ffmpeg.exe');
    }
    return require('ffmpeg-static');
};

// Lê .env só no desenvolvimento. No app empacotado, a variável do ambiente do
// Windows tem prioridade e a chave não vai dentro do instalador.
const loadLocalEnv = () => {
    const file = path.join(__dirname, '..', '.env');
    if (!fs.existsSync(file)) {
        return;
    }
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
        if (!match || process.env[match[1]]) {
            continue;
        }
        process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
};

loadLocalEnv();

// O id da fonte tem a forma "window:<hwnd>:0".
// Devolve o HWND numérico usado pelo win-audio.exe.
const hwndOf = (id) => {
    return Number(String(id).split(':')[1]);
};

// Roda o win-audio.exe e devolve o stdout. Mata o processo se passar do prazo,
// para uma janela que não responde não segurar a lista para sempre.
const runAudio = (args, timeoutMs) => {
    return new Promise((resolve) => {
        const child = spawn(audioExe(), args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
        let out = '';
        let finished = false;
        const done = () => {
            if (finished) {
                return;
            }
            finished = true;
            clearTimeout(timer);
            resolve(out);
        };
        const timer = setTimeout(() => {
            child.kill();
            done();
        }, timeoutMs);
        child.stdout.on('data', (chunk) => {
            out += chunk.toString();
        });
        child.on('error', done);
        child.on('close', done);
    });
};

// Título da última lista, para o getDisplayMedia receber um nome junto do id.
let listed = new Map();

// Converte o PCM cru do win-audio.exe em Float32 no intervalo [-1, 1],
// o formato que a página espera em 'audio-chunk'.
// Float32 é copiado; Int16 é normalizado por 32768. Outros formatos viram vazio.
const samplesFrom = (data, meta) => {
    const bytes = Buffer.from(data);
    if (meta?.isFloat && meta.bitsPerSample === 32) {
        const copy = new Float32Array(bytes.byteLength / 4);
        // Copia para um ArrayBuffer novo: o Buffer do Node pode ser uma
        // visão sobre um pool compartilhado e não pode ir direto ao renderer.
        copy.set(new Float32Array(bytes.buffer, bytes.byteOffset, copy.length));
        return copy;
    }
    if (meta?.bitsPerSample === 16) {
        const view = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
        const copy = new Float32Array(view.length);
        for (let i = 0; i < view.length; i++) {
            copy[i] = view[i] / 32768;
        }
        return copy;
    }
    return new Float32Array();
};

// Invalida a captura atual e mata o processo filho, se houver.
// O incremento de generation acontece mesmo sem processo, para que um
// start-audio concorrente também seja ignorado.
const stopAudio = () => {
    generation += 1;
    if (!capture) {
        return;
    }
    const child = capture;
    capture = null;
    child.kill();
};

// Encaminha um trecho à página só se ainda for da captura vigente
// e a janela continuar aberta.
const sendChunk = (gen, data, meta) => {
    if (gen !== generation || !win || win.isDestroyed()) {
        return;
    }
    const samples = samplesFrom(data, meta);
    if (!samples.length) {
        return;
    }
    win.webContents.send('audio-chunk', { channels: meta?.channels || 2, samples });
};

// Lista as janelas capturáveis como { id, name }.
// Quem enumera é o win-audio.exe, não o desktopCapturer: o Chromium manda
// mensagem para cada janela, inclusive a NvContainerWindowClass da NVIDIA,
// e no Windows 10 isso trava o desktop.
ipcMain.handle('windows', async () => {
    const out = await runAudio(['--windows', String(process.pid)], 5000);
    const list = [];
    listed = new Map();
    for (const line of out.split(/\r?\n/)) {
        const tab = line.indexOf('\t');
        if (tab <= 0) {
            continue;
        }
        const hwnd = line.slice(0, tab).trim();
        const name = line.slice(tab + 1).trim();
        if (!/^\d+$/.test(hwnd) || !name) {
            continue;
        }
        const id = `window:${hwnd}:0`;
        listed.set(id, name);
        list.push({ id, name });
    }
    return list;
});

// Guarda a janela escolhida. pendingVideo alimenta o próximo getDisplayMedia;
// activeSource permanece para o start-audio, que pode ocorrer depois.
// O id é remontado como window:<hwnd>:0. Retorna false se a janela já fechou.
ipcMain.handle('choose', async (_event, id) => {
    const hwnd = hwndOf(id);
    if (!hwnd) {
        pendingVideo = null;
        activeSource = null;
        return false;
    }
    const alive = (await runAudio(['--alive', String(hwnd)], 2000)).trim();
    if (alive !== '1') {
        pendingVideo = null;
        activeSource = null;
        return false;
    }
    const source = { id: `window:${hwnd}:0`, name: listed.get(`window:${hwnd}:0`) || 'janela' };
    pendingVideo = source;
    activeSource = source;
    return true;
});

// Inicia a captura do áudio da janela em activeSource.
// O win-audio.exe escreve no stdout um cabeçalho de 8 bytes
// (sampleRate u32, channels u16, bitsPerSample u16, little-endian)
// e em seguida o PCM contínuo.
// Resolve com { channels, sampleRate } ao ler o cabeçalho, ou null
// se não houver HWND, o processo falhar, ou o cabeçalho não chegar em 2,5 s.
ipcMain.handle('start-audio', () => {
    const hwnd = activeSource ? hwndOf(activeSource.id) : 0;
    if (!hwnd) {
        return null;
    }
    stopAudio();
    const gen = generation;
    const child = spawn(audioExe(), [String(hwnd)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    capture = child;
    return new Promise((resolve) => {
        let settled = false;
        let meta = null;
        let buf = Buffer.alloc(0);
        const finish = (value) => {
            if (settled) {
                return;
            }
            settled = true;
            resolve(value);
        };
        child.stdout.on('data', (chunk) => {
            if (gen !== generation) {
                return;
            }
            buf = Buffer.concat([buf, chunk]);
            if (!meta) {
                if (buf.length < 8) {
                    return;
                }
                meta = { bitsPerSample: buf.readUInt16LE(6), channels: buf.readUInt16LE(4), isFloat: false, sampleRate: buf.readUInt32LE(0) };
                buf = buf.subarray(8);
                finish({ channels: meta.channels || 2, sampleRate: meta.sampleRate || 48000 });
            }
            // Só encaminha frames inteiros (amostra × canais). O resto fica no buffer.
            const frame = Math.max(1, (meta.bitsPerSample / 8) * meta.channels);
            const usable = buf.length - (buf.length % frame);
            if (!usable) {
                return;
            }
            sendChunk(gen, buf.subarray(0, usable), meta);
            buf = buf.subarray(usable);
        });
        child.stderr.on('data', (chunk) => console.error(chunk.toString()));
        child.on('error', (err) => {
            console.error(err);
            finish(null);
        });
        child.on('close', () => finish(null));
        setTimeout(() => finish(null), 2500);
    });
});

// Encerra a captura. O processo filho recebe kill em stopAudio.
ipcMain.handle('stop-audio', () => {
    stopAudio();
});

// Inicia uma saída RTMPS independente da sinalização VDZ.
ipcMain.handle('kick-start', (event, quality) => {
    if (!win || event.sender !== win.webContents) {
        throw new Error('Origem inválida');
    }
    if (kickProcess) {
        throw new Error('A transmissão para a Kick já está ativa');
    }
    const values = {
        bitrate: [5000000, 10000000].includes(Number(quality?.bitrate)) ? Number(quality.bitrate) : 5000000,
        fps: [30, 60].includes(Number(quality?.fps)) ? Number(quality.fps) : 30,
        height: [480, 720].includes(Number(quality?.height)) ? Number(quality.height) : 720,
        width: [854, 1280].includes(Number(quality?.width)) ? Number(quality.width) : 1280,
    };
    const url = `${RTMPS_URL}/${encodeURIComponent(RTMPS_KEY)}`;
    const args = [
        '-hide_banner',
        '-loglevel',
        'warning',
        '-f',
        'matroska',
        '-i',
        'pipe:0',
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-tune',
        'zerolatency',
        '-pix_fmt',
        'yuv420p',
        '-s',
        `${values.width}x${values.height}`,
        '-r',
        String(values.fps),
        '-b:v',
        String(values.bitrate),
        '-minrate',
        String(values.bitrate),
        '-maxrate',
        String(values.bitrate),
        '-bufsize',
        String(values.bitrate * 2),
        '-g',
        String(values.fps * 2),
        '-keyint_min',
        String(values.fps * 2),
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-ar',
        '48000',
        '-f',
        'flv',
        url,
    ];
    const child = spawn(ffmpegExe(), args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    kickProcess = child;
    kickStopping = false;
    child.stderr.on('data', (chunk) => {
        console.error('[Kick/FFmpeg]');
    });
    child.on('error', (err) => {
        console.error(`[Kick/FFmpeg] ${err.message}`);
        if (kickProcess === child) {
            kickProcess = null;
        }
        if (win && !win.isDestroyed()) {
            win.webContents.send('kick-error', 'Não foi possível iniciar o FFmpeg para a Kick');
        }
    });
    child.on('close', (code) => {
        if (kickProcess === child) {
            kickProcess = null;
        }
        if (!kickStopping && code !== 0 && win && !win.isDestroyed()) {
            win.webContents.send('kick-error', 'A conexão com a Kick foi encerrada. Verifique a chave e a conexão de rede.');
        }
    });
    return new Promise((resolve, reject) => {
        child.once('spawn', () => resolve());
        child.once('error', reject);
    });
});

// Escreve fragmentos WebM no FFmpeg sem deixar o IPC ultrapassar o buffer do processo.
ipcMain.handle('kick-chunk', (event, data) => {
    if (!win || event.sender !== win.webContents || !kickProcess || (!Buffer.isBuffer(data) && !ArrayBuffer.isView(data))) {
        throw new Error('Transmissão para a Kick indisponível');
    }
    const child = kickProcess;
    return new Promise((resolve, reject) => {
        const onError = (err) => reject(err);
        child.stdin.once('error', onError);
        child.stdin.write(Buffer.from(data), (err) => {
            child.stdin.removeListener('error', onError);
            if (err) {
                reject(err);
            } else {
                resolve();
            }
        });
    });
});

// Fecha o stdin para o FFmpeg encerrar a transmissão e espera o processo sair.
ipcMain.handle('kick-stop', (event) => {
    if (!win || event.sender !== win.webContents || !kickProcess) {
        return;
    }
    const child = kickProcess;
    kickStopping = true;
    child.stdin.end();
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            child.kill();
            resolve();
        }, 3000);
        child.once('close', () => {
            clearTimeout(timer);
            resolve();
        });
    });
});

// Janela fixa, sem menu e sem throttle em segundo plano, para o áudio
// e o vídeo do stream não pausarem quando a janela perde o foco.
// Fica oculta até o primeiro paint para não piscar fundo branco.
const open = () => {
    win = new BrowserWindow({
        autoHideMenuBar: true,
        backgroundColor: '#000000',
        fullscreenable: false,
        height: 700,
        icon: path.join(__dirname, '..', 'public', 'android-chrome-512x512.png'),
        maximizable: false,
        resizable: false,
        show: false,
        title: 'stream',
        webPreferences: {
            backgroundThrottling: false,
            contextIsolation: true,
            nodeIntegration: false,
            preload: path.join(__dirname, 'preload.js'),
            sandbox: true,
        },
        width: 400,
    });
    win.once('ready-to-show', () => win.show());
    return win.loadURL(VDZ_URL);
};

app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    // getDisplayMedia da página não abre o seletor do sistema:
    // devolve a fonte guardada por 'choose' e a consome na hora.
    // Sem vídeo pedido ou sem fonte pendente, recusa o pedido.
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
        const source = pendingVideo;
        pendingVideo = null;
        if (!request.videoRequested || !source) {
            callback({});
            return;
        }
        callback({ video: source });
    });
    return open();
});

app.on('before-quit', () => {
    stopAudio();
    if (kickProcess) {
        kickStopping = true;
        kickProcess.kill();
        kickProcess = null;
    }
});

// Não há janela secundária; fechar a única encerra o processo.
app.on('window-all-closed', () => {
    app.quit();
});
