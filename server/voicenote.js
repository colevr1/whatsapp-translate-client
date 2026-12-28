// Turns raw speech into a WhatsApp voice message: mono Opus in an Ogg container.
// macOS encodes Opus itself (afconvert) but only writes it into Apple's CAF container,
// so the packets are moved into Ogg here.
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

function wav(pcm, rate) {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8)
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34)
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

/** Opus packets and timing from a CAF file. Times are in 48 kHz samples, as Ogg Opus wants. */
function readCaf(buf) {
  if (buf.toString('latin1', 0, 4) !== 'caff') throw new Error('Unexpected audio file')
  const chunks = {}
  for (let p = 8; p + 12 <= buf.length;) {
    const type = buf.toString('latin1', p, p + 4)
    const size = Number(buf.readBigInt64BE(p + 4))
    const end = size < 0 ? buf.length : p + 12 + size // -1: runs to the end of the file
    chunks[type] = buf.subarray(p + 12, end)
    p = end
  }
  const { desc, pakt, data } = chunks
  if (!desc || !pakt || !data) throw new Error('Unexpected audio file')
  const scale = 48000 / desc.readDoubleBE(0)
  const count = Number(pakt.readBigInt64BE(0))
  const packets = []
  let table = 24
  let offset = 4 // after the edit count
  for (let i = 0; i < count; i++) {
    let size = 0
    let byte
    do { byte = pakt[table++]; size = size * 128 + (byte & 127) } while (byte & 128)
    packets.push(data.subarray(offset, offset += size))
  }
  return {
    packets,
    packetSamples: desc.readUInt32BE(20) * scale,
    samples: Number(pakt.readBigInt64BE(8)) * scale,
    preSkip: pakt.readInt32BE(16) * scale
  }
}

const CRC = Array.from({ length: 256 }, (_, i) => {
  let r = i << 24
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1
  return r >>> 0
})

function oggPage(packets, { serial, seq, granule, flags }) {
  const lacing = packets.flatMap(p => [...Array(Math.floor(p.length / 255)).fill(255), p.length % 255])
  const head = Buffer.alloc(27)
  head.write('OggS', 0)
  head[5] = flags
  head.writeBigInt64LE(BigInt(granule), 6)
  head.writeUInt32LE(serial, 14)
  head.writeUInt32LE(seq, 18)
  head[26] = lacing.length
  const page = Buffer.concat([head, Buffer.from(lacing), ...packets])
  let crc = 0
  for (const b of page) crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ b) & 255]) >>> 0
  page.writeUInt32LE(crc, 22)
  return page
}

function writeOgg({ packets, packetSamples, samples, preSkip }) {
  const serial = Math.floor(Math.random() * 2 ** 32)
  const head = Buffer.alloc(19)
  head.write('OpusHead', 0); head[8] = 1; head[9] = 1
  head.writeUInt16LE(preSkip, 10); head.writeUInt32LE(48000, 12)
  const vendor = Buffer.from('whatsapp-translate')
  const tags = Buffer.alloc(16 + vendor.length)
  tags.write('OpusTags', 0); tags.writeUInt32LE(vendor.length, 8); vendor.copy(tags, 12)

  const pages = [
    oggPage([head], { serial, seq: 0, granule: 0, flags: 2 }),
    oggPage([tags], { serial, seq: 1, granule: 0, flags: 0 })
  ]
  const PER_PAGE = 50 // 1 second
  for (let i = 0; i < packets.length; i += PER_PAGE) {
    const done = Math.min(i + PER_PAGE, packets.length)
    const last = done === packets.length
    pages.push(oggPage(packets.slice(i, done), {
      serial,
      seq: pages.length,
      granule: last ? Math.min(preSkip + samples, done * packetSamples) : done * packetSamples,
      flags: last ? 4 : 0
    }))
  }
  return Buffer.concat(pages)
}

/** The 64 bars WhatsApp draws, 0-100. */
function waveform(pcm) {
  const total = Math.floor(pcm.length / 2)
  const bars = Array.from({ length: 64 }, (_, i) => {
    const from = Math.floor(total * i / 64)
    const to = Math.floor(total * (i + 1) / 64)
    let sum = 0
    for (let s = from; s < to; s++) sum += Math.abs(pcm.readInt16LE(s * 2))
    return to > from ? sum / (to - from) : 0
  })
  const max = Math.max(...bars) || 1
  return Uint8Array.from(bars, b => Math.round(100 * b / max))
}

/** @param {Buffer} pcm mono 16-bit little-endian samples */
export async function makeVoiceNote(pcm, rate = 24000) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-voice-'))
  try {
    const input = path.join(dir, 'in.wav')
    const output = path.join(dir, 'out.caf')
    await fs.writeFile(input, wav(pcm, rate))
    await run('/usr/bin/afconvert', ['-f', 'caff', '-d', `opus@${rate}`, '-b', '32000', input, output], { timeout: 60000 })
    return {
      ogg: writeOgg(readCaf(await fs.readFile(output))),
      seconds: Math.max(1, Math.round(pcm.length / 2 / rate)),
      waveform: waveform(pcm)
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
