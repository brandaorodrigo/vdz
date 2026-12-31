// Toca o PCM da janela na thread de áudio. A página só encaminha os pedaços.
class PcmPlayer extends AudioWorkletProcessor {
    constructor() {
        super();
        this.offset = 0;
        this.queue = [];
        this.queued = 0;
        this.max = Math.round(sampleRate * 0.2);
        this.port.onmessage = (event) => {
            this.push(event.data);
        };
    }

    push(payload) {
        const samples = payload?.samples;
        if (!samples?.length) {
            return;
        }
        const channels = payload.channels || 2;
        let stereo = samples;
        if (channels < 2) {
            stereo = new Float32Array(samples.length * 2);
            for (let i = 0; i < samples.length; i++) {
                stereo[i * 2] = samples[i];
                stereo[i * 2 + 1] = samples[i];
            }
        }
        this.queue.push(stereo);
        this.queued += stereo.length / 2;
        while (this.queued > this.max && this.queue.length > 1) {
            const drop = this.queue.shift();
            this.queued -= drop.length / 2;
        }
    }

    process(_inputs, outputs) {
        const left = outputs[0][0];
        const right = outputs[0][1] || left;
        for (let i = 0; i < left.length; i++) {
            const chunk = this.queue[0];
            if (!chunk) {
                left[i] = 0;
                right[i] = 0;
                continue;
            }
            left[i] = chunk[this.offset];
            right[i] = chunk[this.offset + 1];
            this.offset += 2;
            this.queued -= 1;
            if (this.offset >= chunk.length) {
                this.queue.shift();
                this.offset = 0;
            }
        }
        return true;
    }
}

registerProcessor('pcm-player', PcmPlayer);
