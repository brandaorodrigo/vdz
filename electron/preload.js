const { contextBridge, ipcRenderer } = require('electron');

// Ponte entre a página (renderer) e o processo principal.
// Com contextIsolation ligado, a página não acessa Node nem ipcRenderer direto;
// só o objeto `window.vdz` exposto aqui.
contextBridge.exposeInMainWorld('vdz', {
    // Seleciona a janela (id window:<hwnd>:0) que será capturada.
    // O processo principal guarda essa fonte para o próximo getDisplayMedia.
    choose: (id) => ipcRenderer.invoke('choose', id),

    // Instala a atualização já baixada e reabre o app.
    // Resolve com false se não há download pronto ou se há live no ar.
    installUpdate: () => ipcRenderer.invoke('install-update'),

    // Para de receber trechos de áudio, sem encerrar a captura.
    offAudio: () => ipcRenderer.removeAllListeners('audio-chunk'),

    // Inscreve um único callback para os trechos de áudio.
    // O processo principal envia { channels, samples } no canal 'audio-chunk'.
    // Troca o listener anterior para não acumular handlers.
    onAudio: (fn) => {
        ipcRenderer.removeAllListeners('audio-chunk');
        ipcRenderer.on('audio-chunk', (_event, payload) => fn(payload));
    },

    // Inscreve um único callback para o estado da atualização e já entrega o atual.
    // O estado é { state, percent, version }. Troca o listener anterior.
    onUpdate: (fn) => {
        ipcRenderer.removeAllListeners('update-state');
        ipcRenderer.on('update-state', (_event, update) => fn(update));
        ipcRenderer.invoke('update-state').then((update) => update && fn(update));
    },

    // Avisa que a live começou ou terminou. No ar, o app não instala nada.
    setLive: (on) => ipcRenderer.invoke('live', on),

    // Inicia a captura do áudio da janela escolhida.
    // Resolve com { channels, sampleRate } ou null se não houver janela válida.
    startAudio: () => ipcRenderer.invoke('start-audio'),

    // Encerra o processo de captura de áudio.
    stopAudio: () => ipcRenderer.invoke('stop-audio'),

    // Lista as janelas capturáveis como { id, name }, sem a própria janela do app.
    windows: () => ipcRenderer.invoke('windows'),
});
