// Audio worklet: passes the sound it hears to the page as 16-bit samples.
registerProcessor('recorder', class extends AudioWorkletProcessor {
  process([[channel]]) {
    if (channel) {
      const pcm = Int16Array.from(channel, v => Math.max(-1, Math.min(1, v)) * 32767)
      this.port.postMessage(pcm, [pcm.buffer])
    }
    return true
  }
})
