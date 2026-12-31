// Compartilhado por stream.html e video.html.

// Reserva para quando o servidor não manda iceServers: só STUN, que descobre o endereço público mas não repassa vídeo.
window.iceServers = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];

// Destino extra do log: o servidor grava no arquivo para cruzar stream e espectadores.
let debugOut = null;

const emit = (level, scope, text, extra) => {
    const line = `[vdz ${scope}] ${text}`;
    if (level === 'warn') {
        if (extra === undefined) {
            console.warn(line);
        } else {
            console.warn(line, extra);
        }
    } else if (extra === undefined) {
        console.info(line);
    } else {
        console.info(line, extra);
    }
    if (!debugOut) {
        return;
    }
    try {
        debugOut({ extra, level, scope, t: new Date().toISOString(), text });
    } catch {}
};

// Log de debug. Prefixo fixo para filtrar no console.
window.vdzLog = (scope, text, extra) => {
    emit('info', scope, text, extra);
};

window.vdzWarn = (scope, text, extra) => {
    emit('warn', scope, text, extra);
};

// Manda cada linha ao servidor. Antes do socket abrir, segura a fila.
window.vdzAttach = (ws) => {
    const pending = [];
    const push = (entry) => {
        const data = JSON.stringify({ extra: entry.extra, level: entry.level, scope: entry.scope, t: entry.t, text: entry.text, type: 'debug' });
        if (ws.readyState === 1) {
            ws.send(data);
            return;
        }
        pending.push(data);
    };
    debugOut = push;
    ws.addEventListener('open', () => {
        while (pending.length) {
            ws.send(pending.shift());
        }
    });
    window.vdzLog('debug', 'envio ao servidor ligado');
};

// Tipo do candidato ICE, sem endereço.
window.vdzCandidateType = (candidate) => {
    const raw = typeof candidate === 'string' ? candidate : candidate?.candidate;
    const match = / typ ([a-z0-9]+)/i.exec(raw || '');
    if (match) {
        return match[1];
    }
    return raw ? 'outro' : 'fim';
};

// Resume a mensagem de sinalização. SDP, candidato e iceServers não vão inteiros: têm endereço ou credencial.
window.vdzMsg = (msg) => {
    if (!msg || typeof msg !== 'object') {
        return { type: typeof msg };
    }
    return {
        candidate: msg.candidate ? window.vdzCandidateType(msg.candidate) : undefined,
        ice: msg.iceServers ? msg.iceServers.length : undefined,
        id: msg.id,
        list: Array.isArray(msg.list) ? msg.list.length : undefined,
        name: msg.name,
        sdp: msg.sdp ? `${msg.sdp.type || 'sdp'}:${String(msg.sdp.sdp || '').length}` : undefined,
        type: msg.type,
    };
};

// Foto do peer: estados, caminho e contadores de vídeo/áudio. Sem endereço.
window.vdzStats = async (pc) => {
    const stats = await pc.getStats();
    const items = [...stats.values()];
    const transport = items.find((item) => item.type === 'transport' && item.selectedCandidatePairId);
    const pair = transport
        ? stats.get(transport.selectedCandidatePairId)
        : items.find((item) => item.type === 'candidate-pair' && (item.selected || (item.nominated && item.state === 'succeeded')));
    const local = stats.get(pair?.localCandidateId);
    const remote = stats.get(pair?.remoteCandidateId);
    const snap = {
        bytesReceived: pair?.bytesReceived,
        bytesSent: pair?.bytesSent,
        connection: pc.connectionState,
        gather: pc.iceGatheringState,
        ice: pc.iceConnectionState,
        local: local?.candidateType,
        outgoingBitrate: pair?.availableOutgoingBitrate,
        protocol: local?.protocol || pair?.protocol,
        remote: remote?.candidateType,
        rtt: pair?.currentRoundTripTime,
        signal: pc.signalingState,
    };
    for (const item of items) {
        const video = item.kind === 'video' || item.mediaType === 'video';
        const audio = item.kind === 'audio' || item.mediaType === 'audio';
        if (item.type === 'inbound-rtp' && video) {
            snap.inVideo = {
                bytesReceived: item.bytesReceived,
                fir: item.firCount,
                framesDecoded: item.framesDecoded,
                framesDropped: item.framesDropped,
                framesReceived: item.framesReceived,
                freezeCount: item.freezeCount,
                jitter: item.jitter,
                keyFramesDecoded: item.keyFramesDecoded,
                nack: item.nackCount,
                packetsLost: item.packetsLost,
                packetsReceived: item.packetsReceived,
                pli: item.pliCount,
                totalFreezesDuration: item.totalFreezesDuration,
            };
        }
        if (item.type === 'inbound-rtp' && audio) {
            snap.inAudio = { bytesReceived: item.bytesReceived, jitter: item.jitter, packetsLost: item.packetsLost, packetsReceived: item.packetsReceived };
        }
        if (item.type === 'outbound-rtp' && video) {
            snap.outVideo = {
                bytesSent: item.bytesSent,
                fir: item.firCount,
                framesEncoded: item.framesEncoded,
                framesSent: item.framesSent,
                keyFramesEncoded: item.keyFramesEncoded,
                nack: item.nackCount,
                packetsSent: item.packetsSent,
                pli: item.pliCount,
                qualityLimitationReason: item.qualityLimitationReason,
                targetBitrate: item.targetBitrate,
            };
        }
        if (item.type === 'outbound-rtp' && audio) {
            snap.outAudio = { bytesSent: item.bytesSent, packetsSent: item.packetsSent };
        }
        if (item.type === 'remote-inbound-rtp' && video) {
            snap.remoteVideo = { fractionLost: item.fractionLost, jitter: item.jitter, packetsLost: item.packetsLost, roundTripTime: item.roundTripTime };
        }
    }
    return snap;
};

// Acompanha estados do peer e, a cada 2 s, os contadores. Quadro parado com a conexão de pé vira aviso.
window.vdzWatchPc = (pc, label) => {
    const dumpState = () => {
        window.vdzLog(label, `estado pc=${pc.connectionState} ice=${pc.iceConnectionState} gather=${pc.iceGatheringState} signal=${pc.signalingState}`);
    };
    pc.addEventListener('connectionstatechange', dumpState);
    pc.addEventListener('iceconnectionstatechange', dumpState);
    pc.addEventListener('icegatheringstatechange', dumpState);
    pc.addEventListener('signalingstatechange', dumpState);
    pc.addEventListener('icecandidateerror', (event) => {
        window.vdzWarn(label, `ice erro ${event.errorCode} ${event.errorText || ''} ${event.url ? 'url' : ''}`.trim());
    });
    let lastDecoded = -1;
    let lastEncoded = -1;
    let lastInMove = Date.now();
    let lastOutMove = Date.now();
    const timer = setInterval(() => {
        if (pc.connectionState === 'closed' || pc.signalingState === 'closed') {
            clearInterval(timer);
            window.vdzLog(label, 'stats encerrado');
            return;
        }
        window
            .vdzStats(pc)
            .then((snap) => {
                window.vdzLog(label, 'stats', snap);
                const decoded = snap.inVideo?.framesDecoded;
                if (typeof decoded === 'number') {
                    if (decoded !== lastDecoded) {
                        lastDecoded = decoded;
                        lastInMove = Date.now();
                    } else if (decoded > 0 && Date.now() - lastInMove >= 3000) {
                        window.vdzWarn(label, `vídeo recebido parado há ${Date.now() - lastInMove} ms`, snap);
                    }
                }
                const encoded = snap.outVideo?.framesEncoded;
                if (typeof encoded === 'number') {
                    if (encoded !== lastEncoded) {
                        lastEncoded = encoded;
                        lastOutMove = Date.now();
                    } else if (encoded > 0 && Date.now() - lastOutMove >= 3000) {
                        window.vdzWarn(label, `vídeo enviado parado há ${Date.now() - lastOutMove} ms`, snap);
                    }
                }
            })
            .catch((err) => window.vdzWarn(label, 'stats falhou', err));
    }, 2000);
    pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'closed') {
            clearInterval(timer);
        }
    });
};

// Mute, unmute e fim da faixa. No freeze, mute sem ended aponta rede ou decoder; ended aponta captura.
window.vdzWatchTrack = (track, label) => {
    if (!track) {
        return;
    }
    const settings = track.getSettings?.() || {};
    window.vdzLog(label, `faixa ${track.kind} state=${track.readyState} muted=${track.muted} enabled=${track.enabled}`, {
        frameRate: settings.frameRate,
        height: settings.height,
        width: settings.width,
    });
    track.addEventListener('mute', () => window.vdzWarn(label, `faixa ${track.kind} mute`));
    track.addEventListener('unmute', () => window.vdzLog(label, `faixa ${track.kind} unmute`));
    track.addEventListener('ended', () => window.vdzWarn(label, `faixa ${track.kind} ended`));
};

// Eventos do <video>. waiting/stalled com a live no ar costuma aparecer junto do último quadro parado.
window.vdzWatchVideo = (video, label) => {
    for (const name of ['emptied', 'error', 'loadeddata', 'pause', 'playing', 'resize', 'stalled', 'waiting']) {
        video.addEventListener(name, () => {
            const quality = video.getVideoPlaybackQuality?.();
            window.vdzLog(label, `video ${name} t=${video.currentTime.toFixed(2)} ready=${video.readyState} paused=${video.paused}`, {
                dropped: quality?.droppedVideoFrames,
                height: video.videoHeight,
                total: quality?.totalVideoFrames,
                width: video.videoWidth,
            });
        });
    }
};

// Escreve no console se a mídia vai direto ou por relay (TURN). Mostra só o tipo de cada ponta, sem endereço nem credencial.
window.logPath = (pc, label) => {
    let last = '';
    const read = async () => {
        const stats = await pc.getStats();
        const items = [...stats.values()];
        const transport = items.find((item) => item.type === 'transport' && item.selectedCandidatePairId);
        // Navegador sem selectedCandidatePairId marca o par em uso com selected ou nominated.
        const pair = transport
            ? stats.get(transport.selectedCandidatePairId)
            : items.find((item) => item.type === 'candidate-pair' && (item.selected || (item.nominated && item.state === 'succeeded')));
        const local = stats.get(pair?.localCandidateId)?.candidateType;
        const remote = stats.get(pair?.remoteCandidateId)?.candidateType;
        if (!local || !remote) {
            window.vdzLog(label, 'caminho ainda sem par ICE');
            return;
        }
        const text = `${label}: conexão ${local === 'relay' || remote === 'relay' ? 'relay' : 'direta'} (local ${local}, remoto ${remote})`;
        if (text !== last) {
            last = text;
            console.info(text);
            window.vdzLog(label, text);
        }
    };
    const update = () => read().catch((err) => window.vdzWarn(label, 'caminho falhou', err));
    update();
    // O navegador pode trocar de caminho logo depois de conectar.
    const ice = [...pc.getSenders(), ...pc.getReceivers()].find((item) => item.transport)?.transport.iceTransport;
    if (ice) {
        ice.onselectedcandidatepairchange = update;
    }
};

// Mostra uma mensagem de erro na tela e esconde depois de 5 segundos.
let errorTimer = 0;
window.showError = (message) => {
    window.vdzWarn('erro', typeof message === 'string' ? message : JSON.stringify(message));
    const el = document.getElementById('error');
    el.textContent = typeof message === 'string' ? message : JSON.stringify(message);
    el.style.display = 'block';
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => {
        el.textContent = '';
        el.style.display = 'none';
    }, 5000);
};
