const { contextBridge, ipcRenderer } = require('electron');

// Ponte entre a página (renderer) e o processo principal.
// Com contextIsolation ligado, a página não acessa Node nem ipcRenderer direto;
// só o objeto `window.vdz` exposto aqui.
contextBridge.exposeInMainWorld('vdz', {
    // Seleciona a janela (id window:<hwnd>:0) que será capturada.
    // O processo principal guarda essa fonte para o próximo getDisplayMedia.
    choose: (id) => ipcRenderer.invoke('choose', id),

    // Envia um fragmento WebM ao FFmpeg. A promise espera o stdin aceitar os dados.
    kickChunk: (chunk) => ipcRenderer.invoke('kick-chunk', chunk),

    // Inicia o FFmpeg com a captura convertida para RTMPS da Kick.
    kickStart: (quality) => ipcRenderer.invoke('kick-start', quality),

    // Fecha o encoder e a conexão de saída com a Kick.
    kickStop: () => ipcRenderer.invoke('kick-stop'),

    // Para de receber trechos de áudio, sem encerrar a captura.
    offAudio: () => ipcRenderer.removeAllListeners('audio-chunk'),

    // Inscreve um único callback para os trechos de áudio.
    // O processo principal envia { channels, samples } no canal 'audio-chunk'.
    // Troca o listener anterior para não acumular handlers.
    onAudio: (fn) => {
        ipcRenderer.removeAllListeners('audio-chunk');
        ipcRenderer.on('audio-chunk', (_event, payload) => fn(payload));
    },

    // Recebe erros assíncronos do encoder sem expor ipcRenderer à página.
    onKickError: (fn) => {
        ipcRenderer.removeAllListeners('kick-error');
        ipcRenderer.on('kick-error', (_event, message) => fn(message));
    },

    // Inicia a captura do áudio da janela escolhida.
    // Resolve com { channels, sampleRate } ou null se não houver janela válida.
    startAudio: () => ipcRenderer.invoke('start-audio'),

    // Encerra o processo de captura de áudio.
    stopAudio: () => ipcRenderer.invoke('stop-audio'),

    // Lista as janelas capturáveis como { id, name }, sem a própria janela do app.
    windows: () => ipcRenderer.invoke('windows'),
});
