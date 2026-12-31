// Servidor HTTP (páginas estáticas) e WebSocket (sinalização WebRTC).
// Não carrega o vídeo: só apresenta quem está ao vivo e troca as mensagens
// que o navegador precisa para abrir a conexão peer a peer.

const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');

const app = express();
const server = http.createServer(app);
// O WebSocket compartilha a mesma porta do HTTP.
const wss = new WebSocketServer({ server });

// Cada rota entrega uma página da pasta public.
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

// Arquivo único com o debug de quem transmite e de cada espectador.
app.get('/debug', (_req, res) => {
    res.type('text/plain; charset=utf-8');
    res.sendFile(debugPath, (err) => {
        if (err) {
            res.status(200).send('');
        }
    });
});

// CSS, imagens e demais arquivos de public. index: false evita que
// um index.html solto substitua a rota "/" definida acima.
app.use(express.static(path.join(__dirname, 'public'), { index: false }));

// id -> socket de quem está transmitindo.
const broadcasters = new Map();
// id -> socket de quem está assistindo uma transmissão.
const watchers = new Map();
// sockets da página que só lista quem está online.
const lobbies = new Set();
// Próximo id livre de espectador. O id da transmissão é o nome.
let nextId = 1;

// Envia um objeto JSON se o socket ainda estiver aberto (readyState 1).
const send = (ws, msg) => {
    if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify(msg));
    }
};

// Log de debug no disco. Fica em node/, fora de public/, e só sai por GET /debug.
const debugPath = path.join(__dirname, 'vdz-debug.log');
const debugPrevPath = path.join(__dirname, 'vdz-debug.prev.log');
const DEBUG_MAX = 5_000_000;

const rotateDebug = () => {
    try {
        if (fs.statSync(debugPath).size < DEBUG_MAX) {
            return;
        }
        try {
            fs.unlinkSync(debugPrevPath);
        } catch {}
        fs.renameSync(debugPath, debugPrevPath);
    } catch {}
};

const writeDebug = (who, line) => {
    rotateDebug();
    const text = `${new Date().toISOString()} ${who} ${line}`.replace(/\s+/g, ' ').trim();
    try {
        fs.appendFileSync(debugPath, `${text}\n`);
    } catch (err) {
        console.warn(`debug: ${err.name}`);
    }
};

const debugWho = (ws) => {
    return `${ws.role || '-'} ${ws.id || '-'}`;
};

// Aceita só texto curto. extra vira JSON; SDP e credencial não devem chegar aqui.
const readDebug = (msg) => {
    const level = msg.level === 'warn' ? 'warn' : 'info';
    const scope = String(msg.scope ?? '')
        .replace(/[^\w.-]+/g, '')
        .slice(0, 40);
    const text = String(msg.text ?? '')
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 400);
    let extra = '';
    if (msg.extra !== undefined) {
        try {
            extra = ` ${JSON.stringify(msg.extra).slice(0, 2000)}`;
        } catch {
            extra = '';
        }
    }
    return `${level} [${scope}] ${text}${extra}`;
};

// O id da transmissão é o nome: só letras minúsculas e números, até 40.
const readName = (value) => {
    return String(value ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .slice(0, 40);
};

// Lista atual de transmissões: id e nome de cada broadcaster.
const onlineList = () => {
    return [...broadcasters.entries()].map(([id, socket]) => ({ id, name: socket.name }));
};

// Avisa todas as páginas de lobby que a lista de online mudou.
const publishOnline = () => {
    const list = onlineList();
    for (const lobby of lobbies) {
        send(lobby, { list, type: 'online' });
    }
};

// Tira o transmissor do ar, avisa os espectadores ligados a ele e os esquece,
// para nenhum passar para a próxima live com o mesmo nome.
const endBroadcast = (ws) => {
    if (!broadcasters.delete(ws.id)) {
        return;
    }
    for (const [id, watcher] of watchers) {
        if (watcher.broadcasterId === ws.id) {
            watchers.delete(id);
            writeDebug(`watcher ${id}`, `live ${ws.id} acabou`);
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

// TURN de credencial fixa (ExpressTURN). null quando não está configurado: aí vale a Cloudflare, se houver.
// Com as três variáveis e o endereço inválido, iceServers fica undefined e as páginas usam só STUN.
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
        console.warn('TURN: TURN_SERVER inválido, seguindo só com STUN');
        return { iceServers: undefined };
    }
    const host = `${match[2]}:${port}`;
    return {
        iceServers: [
            // A lista substitui a de common.js nas páginas, então leva os mesmos STUN.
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
// Sem ela, pede à Cloudflare uma credencial de 24 h. Nunca rejeita: sem as variáveis, acima do limite,
// com erro ou depois de 3 s devolve undefined, e a página usa só STUN.
const readIceServers = async (ip) => {
    if (fixedTurn) {
        return fixedTurn.iceServers;
    }
    const { TURN_KEY_API_TOKEN, TURN_KEY_ID } = process.env;
    if (!TURN_KEY_ID || !TURN_KEY_API_TOKEN) {
        return undefined;
    }
    if (!allowTurn(ip)) {
        console.warn('TURN: limite de pedidos atingido, seguindo só com STUN');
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
            console.warn(`TURN: a Cloudflare respondeu ${res.status}, seguindo só com STUN`);
            return undefined;
        }
        const { iceServers } = await res.json();
        return Array.isArray(iceServers) && iceServers.length ? iceServers : undefined;
    } catch (err) {
        // Só o nome do erro: a mensagem do fetch pode repetir o cabeçalho com o token.
        console.warn(`TURN: ${err.name}, seguindo só com STUN`);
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
    writeDebug(debugWho(ws), `ligado à live ${broadcaster.id} ice=${iceServers ? iceServers.length : 0}`);
    send(broadcaster, { iceServers, id, type: 'watcher' });
};

wss.on('connection', (ws, req) => {
    ws.ip = readIp(req);
    writeDebug('- -', 'socket aberto');

    ws.on('message', (data) => {
        let msg;
        try {
            msg = JSON.parse(data.toString());
        } catch {
            // Mensagem que não é JSON é ignorada.
            return;
        }

        // Linha de debug da página. Não assume papel e não entra na sinalização.
        if (msg.type === 'debug') {
            writeDebug(debugWho(ws), readDebug(msg));
            return;
        }

        // Alguém quer começar a transmitir.
        if (msg.type === 'broadcaster') {
            // Cada socket assume um papel uma única vez.
            if (ws.role) {
                return;
            }
            const name = readName(msg.name);
            if (!name) {
                send(ws, { type: 'need-name' });
                return;
            }
            // O nome é o id. Outra pessoa não entra com o mesmo.
            if (broadcasters.has(name)) {
                send(ws, { type: 'name-taken' });
                return;
            }
            ws.role = 'broadcaster';
            ws.id = name;
            ws.name = name;
            broadcasters.set(name, ws);
            writeDebug(debugWho(ws), 'entrou no ar');
            publishOnline();
            return;
        }

        // O transmissor encerrou a live de propósito.
        if (msg.type === 'stop' && ws.role === 'broadcaster') {
            writeDebug(debugWho(ws), 'saiu do ar');
            endBroadcast(ws);
            ws.role = null;
            return;
        }

        // Página que só quer a lista de quem está transmitindo.
        if (msg.type === 'lobby') {
            if (ws.role) {
                return;
            }
            ws.role = 'lobby';
            lobbies.add(ws);
            send(ws, { list: onlineList(), type: 'online' });
            return;
        }

        // Espectador escolheu uma transmissão para assistir.
        if (msg.type === 'watcher') {
            if (ws.role) {
                return;
            }
            const broadcaster = broadcasters.get(readName(msg.id));
            if (!broadcaster) {
                send(ws, { type: 'gone' });
                return;
            }
            writeDebug(`watcher ${readName(msg.id)}`, 'pediu a live');
            startWatcher(ws, broadcaster);
            return;
        }

        // Oferta SDP do transmissor, encaminhada ao espectador certo.
        // iceServers é o que o servidor guardou, nunca o que veio na mensagem.
        if (msg.type === 'offer' && ws.role === 'broadcaster') {
            const watcher = watchers.get(msg.id);
            writeDebug(debugWho(ws), `offer para ${msg.id}`);
            send(watcher, { iceServers: watcher?.iceServers, id: ws.id, sdp: msg.sdp, type: 'offer' });
            return;
        }

        // Resposta SDP do espectador, só aceita se for para a transmissão que ele escolheu.
        if (msg.type === 'answer' && ws.role === 'watcher') {
            if (msg.id !== ws.broadcasterId) {
                return;
            }
            writeDebug(debugWho(ws), `answer para ${ws.broadcasterId}`);
            send(broadcasters.get(ws.broadcasterId), { id: ws.id, sdp: msg.sdp, type: 'answer' });
            return;
        }

        // Candidato ICE, nos dois sentidos, para completar a conexão peer a peer.
        if (msg.type === 'candidate') {
            if (ws.role === 'broadcaster') {
                send(watchers.get(msg.id), { candidate: msg.candidate, id: ws.id, type: 'candidate' });
            } else if (ws.role === 'watcher' && msg.id === ws.broadcasterId) {
                send(broadcasters.get(ws.broadcasterId), { candidate: msg.candidate, id: ws.id, type: 'candidate' });
            }
        }
    });

    // Limpa o papel deste socket quando a conexão cai.
    ws.on('close', () => {
        writeDebug(debugWho(ws), 'socket fechou');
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

// Sobe o servidor na porta pedida. Se já estiver ouvindo, devolve a porta atual.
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

// Só escuta ao rodar este arquivo direto (node server.js). Em teste, quem importa chama listen().
if (require.main === module) {
    listen(process.env.PORT || 3000);
}

module.exports = { close: () => server.close(), listen };
