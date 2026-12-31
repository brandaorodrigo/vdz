// Servidor HTTP (páginas) e WebSocket (sinalização WebRTC).
// A mídia vai direto de quem transmite para quem assiste. O servidor só encaminha as mensagens.

const http = require('http');
const net = require('net');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

app.get('/', (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/list', (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'list.html'));
});

app.get('/stream', (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'stream.html'));
});

app.get('/video', (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'video.html'));
});

app.get('/update', (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'update.html'));
});

app.use(express.static(path.join(__dirname, 'public'), { index: false }));

const broadcasters = new Map();
const watchers = new Map();
const lobbies = new Set();
let nextId = 1;

const send = (ws, msg) => {
    if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify(msg));
    }
};

const readName = (value) => {
    return String(value ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .slice(0, 40);
};

const onlineList = () => {
    return [...broadcasters.entries()].map(([id, socket]) => ({ id, name: socket.name }));
};

const publishOnline = () => {
    const list = onlineList();
    for (const lobby of lobbies) {
        send(lobby, { list, type: 'online' });
    }
};

const endBroadcast = (ws) => {
    if (!broadcasters.delete(ws.id)) {
        return;
    }
    for (const [id, watcher] of watchers) {
        if (watcher.broadcasterId === ws.id) {
            watchers.delete(id);
            send(watcher, { id: ws.id, type: 'stop' });
        }
    }
    publishOnline();
};

// Variável de ambiente sem espaços nem um par de aspas em volta, que costumam vir junto ao colar no painel.
const readEnv = (name) => {
    return String(process.env[name] ?? '')
        .trim()
        .replace(/^(["'])(.*)\1$/, '$2')
        .trim();
};

// TURN de credencial fixa (ExpressTURN). null quando não está configurado: aí vale a Cloudflare.
// O aviso leva o nome da variável, nunca o valor.
const readFixedTurn = () => {
    const names = ['TURN_SERVER', 'TURN_USERNAME', 'TURN_PASSWORD'];
    const [address, username, credential] = names.map(readEnv);
    const missing = names.filter((name) => !readEnv(name));
    if (missing.length) {
        if (missing.length < names.length) {
            console.warn(`TURN: credencial fixa desligada, falta ${missing.join(', ')}`);
        }
        return null;
    }
    // Aceita host, host:porta e o endereço completo, com turn:, turns: e ?transport=.
    const match = /^(?:(turns?):)?([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?(?:\?transport=(?:udp|tcp))?$/i.exec(address);
    const tls = match?.[1]?.toLowerCase() === 'turns';
    const port = Number(match?.[3] ?? (tls ? 5349 : 3478));
    // Endereço ruim não pode chegar às páginas: o RTCPeerConnection recusa a lista inteira e nem o caminho direto abre.
    if (!match || port < 1 || port > 65535) {
        console.warn('TURN: TURN_SERVER inválido');
        return { iceServers: undefined };
    }
    const host = `${match[2]}:${port}`;
    return {
        iceServers: [
            { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
            // O navegador só fala turns: por TCP.
            { credential, urls: tls ? [`turns:${host}?transport=tcp`] : [`turn:${host}?transport=udp`, `turn:${host}?transport=tcp`], username },
        ],
    };
};

// Lido uma vez ao subir: trocar a variável pede reiniciar o servidor.
const fixedTurn = readFixedTurn();

// Pedidos de credencial à Cloudflare aceitos na janela atual: no total e por IP.
const TURN_WINDOW = 10 * 60 * 1000;
const TURN_MAX_IP = 100;
const TURN_MAX_TOTAL = 300;
const turnByIp = new Map();
let turnTotal = 0;
let turnStart = 0;

// O site fica atrás do proxy da hospedagem. Em X-Forwarded-For só o último endereço foi anotado pelo proxy mais próximo;
// os anteriores o cliente pode inventar. Mesmo o último pode ser um servidor da hospedagem, comum a várias pessoas.
const readIp = (req) => {
    const last = String(req.headers['x-forwarded-for'] ?? '')
        .split(',')
        .pop()
        .trim();
    return net.isIP(last) ? last : req.socket.remoteAddress || '';
};

// Conta o pedido e diz se ele cabe no limite. O mapa só cresce com pedido aceito e zera a cada janela,
// então nunca passa de TURN_MAX_TOTAL. O mesmo socket já não repete: o papel de espectador é assumido uma vez só.
const allowTurn = (ip) => {
    const now = Date.now();
    if (now - turnStart >= TURN_WINDOW) {
        turnStart = now;
        turnTotal = 0;
        turnByIp.clear();
    }
    const used = turnByIp.get(ip) || 0;
    if (turnTotal >= TURN_MAX_TOTAL || used >= TURN_MAX_IP) {
        return false;
    }
    turnTotal++;
    turnByIp.set(ip, used + 1);
    return true;
};

// Servidores STUN e TURN de um espectador. A credencial fixa tem prioridade e sai na hora, sem gastar o limite.
// Sem ela, pede à Cloudflare uma credencial de 24 h.
const readIceServers = async (ip) => {
    if (fixedTurn) {
        return fixedTurn.iceServers;
    }
    const { TURN_KEY_API_TOKEN, TURN_KEY_ID } = process.env;
    if (!TURN_KEY_ID || !TURN_KEY_API_TOKEN) {
        return undefined;
    }
    if (!allowTurn(ip)) {
        console.warn('TURN: limite de pedidos atingido');
        return undefined;
    }
    try {
        const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(TURN_KEY_ID)}/credentials/generate-ice-servers`, {
            body: JSON.stringify({ ttl: 86400 }),
            headers: { Authorization: `Bearer ${TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
            method: 'POST',
            signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) {
            console.warn(`TURN: a Cloudflare respondeu ${res.status}`);
            return undefined;
        }
        const { iceServers } = await res.json();
        return Array.isArray(iceServers) && iceServers.length ? iceServers : undefined;
    } catch (err) {
        // Só o nome do erro: a mensagem do fetch pode repetir o cabeçalho com o token.
        console.warn(`TURN: ${err.name}`);
        return undefined;
    }
};

// Liga o espectador à live e pede ao transmissor uma oferta WebRTC para ele.
// Ele entra em watchers antes da espera, para o stop da live chegar mesmo sem a credencial pronta.
const startWatcher = async (ws, broadcaster) => {
    const id = nextId++;
    ws.role = 'watcher';
    ws.id = id;
    ws.broadcasterId = broadcaster.id;
    watchers.set(id, ws);
    const iceServers = await readIceServers(ws.ip);
    // Na espera o espectador pode ter saído, ou a live ter acabado e outra pessoa ter assumido o mesmo nome.
    if (watchers.get(id) !== ws || broadcasters.get(ws.broadcasterId) !== broadcaster) {
        return;
    }
    ws.iceServers = iceServers;
    ws.broadcaster = broadcaster;
    // Sem credencial o campo é undefined e some no JSON.
    send(broadcaster, { iceServers, id, type: 'watcher' });
};

wss.on('connection', (ws, req) => {
    ws.ip = readIp(req);
    ws.isAlive = true;
    ws.on('pong', () => {
        ws.isAlive = true;
    });

    ws.on('message', (data) => {
        let msg;
        try {
            msg = JSON.parse(data.toString());
        } catch {
            return;
        }

        // Hostinger fecha WebSocket ocioso. O ping da página e o pong daqui mantêm tráfego.
        if (msg.type === 'ping') {
            ws.isAlive = true;
            send(ws, { type: 'pong' });
            return;
        }

        if (msg.type === 'broadcaster') {
            if (ws.role) {
                return;
            }
            const name = readName(msg.name);
            if (!name) {
                send(ws, { type: 'need-name' });
                return;
            }
            if (broadcasters.has(name)) {
                send(ws, { type: 'name-taken' });
                return;
            }
            ws.role = 'broadcaster';
            ws.id = name;
            ws.name = name;
            broadcasters.set(name, ws);
            publishOnline();
            return;
        }

        if (msg.type === 'stop' && ws.role === 'broadcaster') {
            endBroadcast(ws);
            ws.role = null;
            return;
        }

        if (msg.type === 'lobby') {
            if (ws.role) {
                return;
            }
            ws.role = 'lobby';
            lobbies.add(ws);
            send(ws, { list: onlineList(), type: 'online' });
            return;
        }

        if (msg.type === 'watcher') {
            if (ws.role) {
                return;
            }
            const broadcaster = broadcasters.get(readName(msg.id));
            if (!broadcaster) {
                send(ws, { type: 'gone' });
                return;
            }
            startWatcher(ws, broadcaster);
            return;
        }

        // iceServers é o que o servidor guardou, nunca o que veio na mensagem.
        if (msg.type === 'offer' && ws.role === 'broadcaster') {
            const watcher = watchers.get(msg.id);
            send(watcher, { iceServers: watcher?.iceServers, id: ws.id, sdp: msg.sdp, type: 'offer' });
            return;
        }

        if (msg.type === 'answer' && ws.role === 'watcher') {
            if (msg.id !== ws.broadcasterId) {
                return;
            }
            send(broadcasters.get(ws.broadcasterId), { id: ws.id, sdp: msg.sdp, type: 'answer' });
            return;
        }

        if (msg.type === 'candidate') {
            if (ws.role === 'broadcaster') {
                send(watchers.get(msg.id), { candidate: msg.candidate, id: ws.id, type: 'candidate' });
            } else if (ws.role === 'watcher' && msg.id === ws.broadcasterId) {
                send(broadcasters.get(ws.broadcasterId), { candidate: msg.candidate, id: ws.id, type: 'candidate' });
            }
        }
    });

    ws.on('close', () => {
        if (ws.role === 'broadcaster') {
            endBroadcast(ws);
            return;
        }
        if (ws.role === 'lobby') {
            lobbies.delete(ws);
            return;
        }
        // Quem saiu durante a espera da credencial não tem ws.broadcaster: o transmissor nem soube dele.
        if (ws.role === 'watcher' && watchers.delete(ws.id)) {
            send(ws.broadcaster, { id: ws.id, type: 'watcher-gone' });
        }
    });
});

// Ping nativo do WebSocket, além do ping em JSON das páginas.
setInterval(() => {
    for (const ws of wss.clients) {
        if (!ws.isAlive) {
            ws.terminate();
            continue;
        }
        ws.isAlive = false;
        ws.ping();
    }
}, 20000);

const listen = (port = 3000) => {
    if (server.listening) {
        return Promise.resolve(server.address().port);
    }
    return new Promise((resolve, reject) => {
        const onError = (err) => {
            server.off('error', onError);
            reject(err);
        };
        server.once('error', onError);
        server.listen(port, () => {
            server.off('error', onError);
            resolve(server.address().port);
        });
    });
};

if (require.main === module) {
    listen(process.env.PORT || 3000);
}

module.exports = { close: () => server.close(), listen };
