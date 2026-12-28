// Records Codex's live voice. With a ChatGPT sign-in it only speaks over a WebRTC call.
const RATE = 24000
const LOUD = 200 // of 32767: anything below is silence
const wait = ms => new Promise(r => setTimeout(r, ms))

function connected(pc) {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (pc.connectionState === 'connected') resolve()
      if (pc.connectionState === 'failed') reject(new Error('Couldn’t connect to Codex’s voice service'))
    }
    pc.onconnectionstatechange = check
    check()
    setTimeout(() => reject(new Error('Couldn’t connect to Codex’s voice service')), 15000)
  })
}

/**
 * @param begin sends our offer to the server; resolves with { call, answer }
 * @param say asks for the text to be spoken; resolves once Codex has said it all
 * @returns {{ call: string, pcm: Blob }} 24 kHz mono, 16-bit
 */
export async function recordCall(begin, say) {
  const ctx = new AudioContext({ sampleRate: RATE })
  const pc = new RTCPeerConnection()
  const speaker = new Audio()
  try {
    await ctx.resume()
    await ctx.audioWorklet.addModule('/recorder.js')

    // The voice only runs while it receives sound, so send noise too faint to hear. The microphone is never used.
    const noise = ctx.createBufferSource()
    noise.buffer = ctx.createBuffer(1, RATE * 2, RATE)
    noise.buffer.copyToChannel(Float32Array.from({ length: RATE * 2 }, () => (Math.random() - 0.5) * 0.0006), 0)
    noise.loop = true
    const input = ctx.createMediaStreamDestination()
    noise.connect(input)
    noise.start()
    pc.addTrack(input.stream.getAudioTracks()[0], input.stream)
    pc.createDataChannel('oai-events')

    const chunks = []
    let total = 0
    let first = -1 // where the speech starts and ends, in samples
    let last = -1
    pc.ontrack = ({ track }) => {
      const stream = new MediaStream([track])
      speaker.muted = true // Chromium only delivers call audio that some element plays
      speaker.srcObject = stream
      speaker.play().catch(() => {})
      const recorder = new AudioWorkletNode(ctx, 'recorder', { channelCount: 1, channelCountMode: 'explicit' })
      recorder.port.onmessage = ({ data }) => {
        if (data.some(v => Math.abs(v) > LOUD)) {
          if (first < 0) first = total
          last = total + data.length
        }
        chunks.push(data)
        total += data.length
      }
      ctx.createMediaStreamSource(stream).connect(recorder).connect(ctx.destination)
    }

    await pc.setLocalDescription(await pc.createOffer())
    for (let i = 0; i < 30 && pc.iceGatheringState !== 'complete'; i++) await wait(100)
    const { call, answer } = await begin(pc.localDescription.sdp)
    await pc.setRemoteDescription({ type: 'answer', sdp: answer })
    await connected(pc)
    await say(call)

    // everything is said, but the sound arrives in real time: wait for it to go quiet
    const from = total
    while (last < 0 || total - Math.max(last, from) < RATE * 2) {
      if (last < 0 && total - from > RATE * 15) throw new Error('Codex sent no sound. Try again.')
      if (pc.connectionState !== 'connected') throw new Error('The connection to Codex was lost. Try again.')
      await wait(100)
    }
    const samples = new Int16Array(total)
    let at = 0
    for (const c of chunks) { if (at + c.length > total) break; samples.set(c, at); at += c.length }
    const margin = RATE * 0.15
    return { call, pcm: new Blob([samples.slice(Math.max(0, first - margin), last + margin)]) }
  } finally {
    pc.close()
    speaker.srcObject = null
    ctx.close()
  }
}
