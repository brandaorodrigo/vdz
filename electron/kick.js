const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { app, ipcMain } = require('electron');

// Publica na Kick o WebM que a página grava. A captura da janela continua
// na ponte do stream (window.vdz). A chave fica em kick-config.json e não vai para o renderer.
// VDZ_KICK_OUT, se existir, troca o destino por um arquivo local.

const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 60;
const VIDEO_BITRATE = '10000k';

let ffmpeg = null;
let run = 0;
let secret = '';
let encoderName = null;
// webContents da página que pediu a publicação. É quem recebe o estado.
let page = null;

function ffmpegBin() {
    try {
        const raw = require('ffmpeg-static');
        if (!raw) {
            return null;
        }
        const unpacked = raw.includes('app.asar') ? raw.replace('app.asar', 'app.asar.unpacked') : raw;
        if (fs.existsSync(unpacked)) {
            return unpacked;
        }
        if (fs.existsSync(raw)) {
            return raw;
        }
        return null;
    } catch {
        return null;
    }
}

// O ingest da Kick é rtmps://<host>/app/<chave>.
// Se a URL já termina em /app, não duplica o caminho.
function ingestUrl(base, streamKey) {
    const root = String(base || '')
        .trim()
        .replace(/\/+$/, '');
    if (!root.startsWith('rtmps://')) {
        throw new Error('protocol');
    }
    if (!streamKey || /[\s/?#]/.test(streamKey)) {
        throw new Error('key');
    }
    const withApp = /\/app$/i.test(root) ? root : `${root}/app`;
    return `${withApp}/${streamKey}`;
}

// Tira a chave de qualquer texto que vá para o log.
function redact(text, secret) {
    const raw = String(text || '');
    if (!secret) {
        return raw;
    }
    return raw.split(secret).join('***');
}

// No instalador o JSON vai em resources. Em desenvolvimento fica ao lado deste arquivo.
function configFile() {
    if (app.isPackaged) {
        return path.join(process.resourcesPath, 'kick-config.json');
    }
    return path.join(__dirname, 'kick-config.json');
}

function readConfig() {
    let data;
    try {
        data = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    } catch {
        return { error: 'Não encontrei a configuração da Kick', ok: false };
    }
    if (!data?.KICK_URL || !data?.KICK_KEY) {
        return { error: 'Não encontrei a configuração da Kick', ok: false };
    }
    const override = (process.env.VDZ_KICK_OUT || '').trim();
    try {
        const output = override || ingestUrl(data.KICK_URL, data.KICK_KEY);
        return { key: data.KICK_KEY, ok: true, output };
    } catch (err) {
        if (err?.message === 'protocol') {
            return { error: 'KICK_URL precisa começar com rtmps://', ok: false };
        }
        return { error: 'KICK_KEY inválida', ok: false };
    }
}

function safe(text) {
    return redact(text, secret).replace(/\s+/g, ' ').trim();
}

function sendStatus(payload) {
    if (!page || page.isDestroyed()) {
        return;
    }
    page.send('kick-status', payload);
}

function videoCodecArgs(name) {
    if (name === 'h264_nvenc') {
        return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-profile:v', 'high', '-rc', 'cbr', '-tune', 'll'];
    }
    if (name === 'h264_amf') {
        return ['-c:v', 'h264_amf', '-profile:v', 'high', '-quality', 'speed', '-rc', 'cbr'];
    }
    if (name === 'h264_qsv') {
        return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-profile:v', 'high'];
    }
    const x264 = 'keyint=120:min-keyint=120:open-gop=0:scenecut=0';
    return ['-c:v', 'libx264', '-level', '4.2', '-preset', 'veryfast', '-profile:v', 'high', '-x264-params', x264];
}

function videoFilter() {
    const scale = `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease:flags=bicubic`;
    const pad = `pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2`;
    return [scale, pad, 'setsar=1', `fps=${FPS}`, 'format=yuv420p'].join(',');
}

function buildArgs(output, encoder) {
    return [
        '-hide_banner',
        '-y',
        '-loglevel',
        'warning',
        '-nostats',
        '-progress',
        'pipe:1',
        '-fflags',
        '+genpts+nobuffer',
        '-flags',
        'low_delay',
        '-probesize',
        '1M',
        '-analyzeduration',
        '1000000',
        '-f',
        'webm',
        '-i',
        'pipe:0',
        '-vf',
        videoFilter(),
        ...videoCodecArgs(encoder),
        '-b:v',
        VIDEO_BITRATE,
        '-maxrate',
        VIDEO_BITRATE,
        '-bufsize',
        '20000k',
        '-pix_fmt',
        'yuv420p',
        '-g',
        String(FPS * 2),
        '-r',
        String(FPS),
        '-af',
        'aresample=async=1:first_pts=0',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-max_muxing_queue_size',
        '1024',
        '-f',
        'flv',
        '-flvflags',
        'no_duration_filesize',
        output,
    ];
}

function humanize(detail) {
    const text = detail.toLowerCase();
    if (text.includes('403') || text.includes('401') || text.includes('forbidden')) {
        return 'A Kick recusou a chave de transmissão';
    }
    if (text.includes('connection refused') || text.includes('timed out') || text.includes('error opening output') || text.includes('failed to')) {
        return 'Não foi possível conectar na Kick';
    }
    return 'A transmissão para a Kick caiu';
}

function encoderWorks(bin, name) {
    return new Promise((resolve) => {
        const child = spawn(
            bin,
            [
                '-hide_banner',
                '-loglevel',
                'error',
                '-f',
                'lavfi',
                '-i',
                'nullsrc=s=1280x720:r=30:d=0.2',
                '-f',
                'lavfi',
                '-i',
                'anullsrc=r=48000:cl=stereo:d=0.2',
                ...videoCodecArgs(name),
                '-b:v',
                '1000k',
                '-pix_fmt',
                'yuv420p',
                '-c:a',
                'aac',
                '-f',
                'null',
                '-',
            ],
            { windowsHide: true },
        );
        let settled = false;
        const finish = (ok) => {
            if (settled) {
                return;
            }
            settled = true;
            resolve(ok);
        };
        const timer = setTimeout(() => {
            try {
                child.kill();
            } catch {
                // O processo de teste já tinha saído.
            }
            finish(false);
        }, 8000);
        child.on('error', () => {
            clearTimeout(timer);
            finish(false);
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            finish(code === 0);
        });
    });
}

async function pickEncoder(bin) {
    if (encoderName) {
        return encoderName;
    }
    for (const name of ['h264_nvenc', 'h264_amf', 'h264_qsv', 'libx264']) {
        if (await encoderWorks(bin, name)) {
            encoderName = name;
            return name;
        }
    }
    encoderName = 'libx264';
    return encoderName;
}

function stopFfmpeg() {
    run += 1;
    const child = ffmpeg;
    ffmpeg = null;
    if (!child) {
        return;
    }
    try {
        child.stdin.end();
    } catch {
        // O pipe já estava fechado.
    }
    const timer = setTimeout(() => {
        try {
            child.kill();
        } catch {
            // O ffmpeg já tinha encerrado.
        }
    }, 1500);
    child.once('close', () => clearTimeout(timer));
}

function toBuffer(bytes) {
    if (!bytes) {
        return Buffer.alloc(0);
    }
    if (typeof bytes === 'string') {
        return Buffer.from(bytes, 'base64');
    }
    if (Buffer.isBuffer(bytes)) {
        return bytes;
    }
    if (bytes instanceof ArrayBuffer) {
        return Buffer.from(bytes);
    }
    if (ArrayBuffer.isView(bytes)) {
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    if (Array.isArray(bytes)) {
        return Buffer.from(bytes);
    }
    return Buffer.alloc(0);
}

function writeChunk(bytes) {
    if (!ffmpeg?.stdin?.writable) {
        return;
    }
    try {
        ffmpeg.stdin.write(toBuffer(bytes));
    } catch {
        // O ffmpeg já encerrou e o pipe quebrou.
    }
}

function startFfmpeg(bin, encoder, output) {
    stopFfmpeg();
    const gen = run;
    const child = spawn(bin, buildArgs(output, encoder), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    ffmpeg = child;
    let announced = false;
    let lastError = '';
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => {
        if (gen !== run || announced) {
            return;
        }
        if (/frame=\s*[1-9]/.test(chunk.toString())) {
            announced = true;
            sendStatus({ state: 'live' });
        }
    });
    child.stderr.on('data', (chunk) => {
        const line = safe(chunk.toString());
        if (!line) {
            return;
        }
        lastError = line.slice(0, 300);
        console.error(line);
    });
    child.on('error', (err) => {
        if (gen !== run) {
            return;
        }
        console.error(err);
        sendStatus({ detail: 'Não encontrei o ffmpeg', state: 'error' });
    });
    child.on('close', () => {
        if (gen !== run) {
            return;
        }
        if (ffmpeg === child) {
            ffmpeg = null;
        }
        sendStatus({ detail: humanize(lastError), state: 'error' });
    });
}

function setup() {
    ipcMain.handle('kick-config', () => {
        const cfg = readConfig();
        if (!cfg.ok) {
            return { error: cfg.error, ok: false };
        }
        return { ok: true };
    });

    ipcMain.handle('kick-publish', async (event) => {
        const cfg = readConfig();
        if (!cfg.ok) {
            return { error: cfg.error, ok: false };
        }
        const bin = ffmpegBin();
        if (!bin) {
            return { error: 'Não encontrei o ffmpeg', ok: false };
        }
        page = event.sender;
        secret = cfg.key;
        try {
            const encoder = await pickEncoder(bin);
            startFfmpeg(bin, encoder, cfg.output);
            return { ok: true };
        } catch (err) {
            console.error(err);
            return { error: 'Não foi possível transmitir', ok: false };
        }
    });

    ipcMain.handle('kick-stop', () => {
        stopFfmpeg();
    });

    ipcMain.on('kick-chunk', (_event, bytes) => {
        writeChunk(bytes);
    });
}

module.exports = { setup, stop: stopFfmpeg };
