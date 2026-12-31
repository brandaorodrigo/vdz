// Compartilhado pelas páginas. Só STUN: o caminho direto, sem TURN.

window.iceServers = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];

window.liveName = (value) => {
    return String(value ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .slice(0, 40);
};

let errorTimer = 0;
window.showError = (message) => {
    const el = document.getElementById('error');
    if (!el) {
        return;
    }
    el.textContent = typeof message === 'string' ? message : String(message);
    el.style.display = 'block';
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => {
        el.textContent = '';
        el.style.display = 'none';
    }, 5000);
};

// Abre o WebSocket e o mantém vivo. A Hostinger fecha socket ocioso.
window.openSocket = ({ onClose, onMessage, onOpen } = {}) => {
    const url = `${location.protocol === 'https:' ? 'wss://' : 'ws://'}${location.host}`;
    let ws = null;
    let pingTimer = 0;
    let closed = false;
    let retry = 0;

    const send = (msg) => {
        if (ws && ws.readyState === 1) {
            ws.send(JSON.stringify(msg));
        }
    };

    const connect = () => {
        if (closed) {
            return;
        }
        ws = new WebSocket(url);
        ws.addEventListener('open', () => {
            retry = 0;
            clearInterval(pingTimer);
            pingTimer = setInterval(() => send({ type: 'ping' }), 15000);
            onOpen?.(ws);
        });
        ws.addEventListener('message', (ev) => {
            let msg;
            try {
                msg = JSON.parse(ev.data);
            } catch {
                return;
            }
            if (msg.type === 'pong') {
                return;
            }
            onMessage?.(msg, ws);
        });
        ws.addEventListener('close', () => {
            clearInterval(pingTimer);
            onClose?.();
            if (!closed) {
                retry += 1;
                setTimeout(connect, Math.min(5000, 500 * retry));
            }
        });
    };

    connect();
    return {
        close: () => {
            closed = true;
            clearInterval(pingTimer);
            ws?.close();
        },
        get readyState() {
            return ws ? ws.readyState : 3;
        },
        send,
    };
};
