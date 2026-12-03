'use strict'

// Evitamos que un error de red (DNS/UDP) tire todo el proceso del panel.
process.on('uncaughtException', (err) => {
  console.error('[error evitado] ' + (err && err.stack ? err.stack : err))
})
process.on('unhandledRejection', (err) => {
  console.error('[promesa rechazada] ' + err)
})

const express = require('express')
const path = require('path')
const { createBot } = require('./bot')

const app = express()
app.use(express.json())
app.use(express.static(path.join(__dirname, 'public')))

// Registro multi-cuenta: cada cuenta es un bot independiente con su propia
// autenticacion Xbox (codigo de dispositivo) y su propia conexion.
const bots = new Map()

function getBot (id) {
  const account = String(id || 'bot1').trim() || 'bot1'
  if (!/^[A-Za-z0-9_-]{1,24}$/.test(account)) throw new Error('Nombre de cuenta invalido')
  if (!bots.has(account)) bots.set(account, createBot({ account, name: 'Vanish-' + account }))
  return bots.get(account)
}

function pickBot (req) {
  const body = req.body || {}
  return getBot(body.account || req.query.account)
}

function listBots () {
  return Array.from(bots.keys()).map(id => {
    const b = bots.get(id)
    const s = b.getStatus()
    return { account: id, status: s.status, lastAction: s.lastAction, profile: s.profile, master: s.companion.master }
  })
}

app.get('/api/bots', (req, res) => res.json({ ok: true, bots: listBots() }))

// Crea/registra una cuenta nueva sin necesidad de conectarla todavia.
app.post('/api/bot/add', (req, res) => {
  try {
    pickBot(req)
    res.json({ ok: true, bots: listBots() })
  } catch (e) {
    res.status(400).json({ ok: false, error: String(e && e.message ? e.message : e) })
  }
})

app.get('/api/status', (req, res) => res.json(pickBot(req).getStatus()))

app.post('/api/bot/start', (req, res) => {
  const body = req.body || {}
  try {
    const b = getBot(body.account)
    b.start({
      source: body.source,
      target: body.transferTarget || body.target,
      player: body.player
    })
    res.json({ ok: true, status: b.getStatus() })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e) })
  }
})

app.post('/api/bot/transfer', (req, res) => {
  const body = req.body || {}
  const b = pickBot(req)
  const ok = b.transfer(body.server)
  res.json({ ok, status: b.getStatus() })
})

app.post('/api/bot/tpa', (req, res) => {
  const body = req.body || {}
  const b = pickBot(req)
  const ok = b.tpa(body.player)
  res.json({ ok, status: b.getStatus() })
})

app.post('/api/bot/stop', (req, res) => {
  const b = pickBot(req)
  b.stop()
  res.json({ ok: true, status: b.getStatus() })
})

app.post('/api/companion/config', (req, res) => {
  const b = pickBot(req)
  const cfg = b.configureCompanion(req.body || {})
  res.json({ ok: true, companion: cfg, status: b.getStatus() })
})

app.post('/api/companion/action', (req, res) => {
  const body = req.body || {}
  const b = pickBot(req)
  const result = b.companionAction(body.action, body)
  res.json({ ...result, status: b.getStatus() })
})

app.post('/api/bot/command', (req, res) => {
  const body = req.body || {}
  const b = pickBot(req)
  const ok = body.command ? b.sendCommandRaw(body.command) : false
  res.json({ ok })
})

app.get('/api/health', (req, res) => res.json({ ok: true }))

const PORT = parseInt(process.env.PORT || '3000', 10)

app.listen(PORT, () => {
  console.log('Panel de control del bot de Minecraft Bedrock: http://localhost:' + PORT)
})

module.exports = app
