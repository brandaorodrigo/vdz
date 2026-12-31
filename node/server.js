// Servidor HTTP (páginas) e WebSocket (sinalização WebRTC).
// A mídia vai direto de quem transmite para quem assiste. O servidor só encaminha as mensagens.

const http = require('http');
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

wss.on('connection', (ws) => {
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
            const id = nextId++;
            ws.role = 'watcher';
            ws.id = id;
            ws.broadcasterId = broadcaster.id;
            ws.broadcaster = broadcaster;
            watchers.set(id, ws);
            send(broadcaster, { id, type: 'watcher' });
            return;
        }

        if (msg.type === 'offer' && ws.role === 'broadcaster') {
            send(watchers.get(msg.id), { id: ws.id, sdp: msg.sdp, type: 'offer' });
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
