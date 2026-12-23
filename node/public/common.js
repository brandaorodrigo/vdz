// Compartilhado por stream.html e video.html.

// Reserva para quando o servidor não manda iceServers: só STUN, que descobre o endereço público mas não repassa vídeo.
window.iceServers = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];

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
            return;
        }
        const text = `${label}: conexão ${local === 'relay' || remote === 'relay' ? 'relay' : 'direta'} (local ${local}, remoto ${remote})`;
        if (text !== last) {
            last = text;
            console.info(text);
        }
    };
    const update = () => read().catch(() => {});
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
    const el = document.getElementById('error');
    el.textContent = typeof message === 'string' ? message : JSON.stringify(message);
    el.style.display = 'block';
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => {
        el.textContent = '';
        el.style.display = 'none';
    }, 5000);
};
