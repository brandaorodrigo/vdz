// Toca o PCM da janela na thread de áudio. A página só encaminha os pedaços.
// A fila fica perto de 60 ms: abaixo disso falta folga para o IPC; acima, o som atrasa.
class PcmPlayer extends AudioWorkletProcessor {
    constructor() {
        super();
        this.cap = Math.round(sampleRate * 0.12);
        this.channels = 2;
        this.frames = 0;
        this.hold = null;
        this.read = 0;
        this.slack = Math.round(sampleRate * 0.01);
        this.target = Math.round(sampleRate * 0.06);
        // Um segundo de folga física. O atraso útil é o alvo, bem menor.
        this.capacity = sampleRate;
        this.buffer = new Float32Array(this.capacity * 2);
        this.write = 0;
        this.port.onmessage = (event) => {
            this.push(event.data);
        };
    }

    // Descarta o áudio mais antigo até sobrar `keep` quadros.
    dropTo(keep) {
        const extra = this.frames - keep;
        if (extra <= 0) {
            return;
        }
        this.read = (this.read + extra) % this.capacity;
        this.frames -= extra;
    }

    pull(left, right, index) {
        const offset = this.read * 2;
        left[index] = this.buffer[offset];
        right[index] = this.buffer[offset + 1];
        this.read = (this.read + 1) % this.capacity;
        this.frames -= 1;
    }

    skip() {
        this.read = (this.read + 1) % this.capacity;
        this.frames -= 1;
    }

    pushFrame(left, right) {
        if (this.frames >= this.capacity) {
            this.dropTo(this.capacity - 1);
        }
        const index = this.write * 2;
        this.buffer[index] = left;
        this.buffer[index + 1] = right;
        this.write = (this.write + 1) % this.capacity;
        this.frames += 1;
    }

    // Converte o pedaço para estéreo no anel. Mono é duplicado.
    push(payload) {
        const samples = payload?.samples;
        if (!samples?.length) {
            return;
        }
        const channels = payload.channels || this.channels;
        this.channels = channels;
        if (channels < 2) {
            for (let i = 0; i < samples.length; i++) {
                this.pushFrame(samples[i], samples[i]);
            }
        } else {
            let i = 0;
            if (this.hold !== null) {
                this.pushFrame(this.hold, samples[0]);
                this.hold = null;
                i = 1;
            }
            for (; i + 1 < samples.length; i += 2) {
                this.pushFrame(samples[i], samples[i + 1]);
            }
            if (i < samples.length) {
                this.hold = samples[i];
            }
        }
        if (this.frames > this.cap) {
            this.dropTo(this.target);
        }
    }

    process(_inputs, outputs) {
        const output = outputs[0];
        const left = output[0];
        const right = output[1] || output[0];
        // Relógio um pouco rápido: neste bloco come um quadro extra e a fila volta ao alvo.
        if (this.frames > this.target + this.slack) {
            this.skip();
        }
        for (let i = 0; i < left.length; i++) {
            if (this.frames > 0) {
                this.pull(left, right, i);
            } else {
                left[i] = 0;
                right[i] = 0;
            }
        }
        return true;
    }
}

registerProcessor('pcm-player', PcmPlayer);
