// Escanea puertos de LifeBoat con un RakNet unconnected ping (inofensivo)
// para encontrar el servidor directo del mundo sm39.
const dgram = require('dgram')
const MAGIC = Buffer.from([0x00, 0xff, 0xff, 0x00, 0xfe, 0xfe, 0xfe, 0xfe, 0xfd, 0xfd, 0xfd, 0xfd, 0x12, 0x34, 0x56, 0x78])

function pingPort (host, port) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4')
    let done = false
    const finish = (r) => { if (!done) { done = true; try { sock.close() } catch (e) {} resolve(r) } }
    const ping = Buffer.alloc(1 + 8 + 16 + 8)
    ping[0] = 0x01
    ping.writeBigInt64BE(0n, 1)
    MAGIC.copy(ping, 9)
    ping.writeBigInt64BE(1n, 25)
    sock.on('message', (m) => {
      if (m.length && m[0] === 0x1c) {
        // pong: 1 id + 8 time + 8 guid + 2 len + string
        let off = 17
        const len = m.readInt16BE(off); off += 2
        const str = m.toString('utf8', off, off + len)
        finish({ port, str })
      } else finish(null)
    })
    sock.on('error', () => finish(null))
    sock.send(ping, port, host, () => setTimeout(() => finish(null), 2200))
  })
}

async function main () {
  const host = process.argv[2] || '15.204.205.143'
  const start = parseInt(process.argv[3] || '19132', 10)
  const count = parseInt(process.argv[4] || '64', 10)
  const jobs = []
  for (let i = 0; i < count; i++) jobs.push(pingPort(host, start + i))
  const res = (await Promise.all(jobs)).filter(Boolean)
  res.forEach(r => {
    const motd = r.str.replace(/;/g, ' | ').slice(0, 130)
    console.log(`${r.port}: ${motd}`)
  })
  if (!res.length) console.log('sin respuesta en el rango ' + start + '-' + (start + count - 1))
}

main().catch(e => { console.error(e); process.exit(1) })
