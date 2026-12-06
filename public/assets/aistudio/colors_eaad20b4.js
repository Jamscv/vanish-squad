'use strict'

const DEFAULTS = {
  primary: '#8A2BE2',
  secondary: '#4F7CFF',
  glow: '#B388FF'
}

function normalizeHex (hex) {
  const h = String(hex || '').replace(/^#/, '').toUpperCase()
  return /^[0-9A-F]{6}$/.test(h) ? h : null
}

function hexToMc (hex) {
  const h = normalizeHex(hex)
  return h ? `§#${h}` : '§f'
}

function hexToRgb (hex) {
  const h = normalizeHex(hex)
  if (!h) return [255, 255, 255]
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16)
  ]
}

function rgbToHex (r, g, b) {
  const c = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase()
  return `#${c(r)}${c(g)}${c(b)}`
}

function lerp (a, b, t) {
  return a + (b - a) * t
}

function lerpHex (a, b, t) {
  const [ar, ag, ab] = hexToRgb(a)
  const [br, bg, bb] = hexToRgb(b)
  return rgbToHex(lerp(ar, br, t), lerp(ag, bg, t), lerp(ab, bb, t))
}

function sampleGradient (t, primary, secondary, glow) {
  let p = t % 1
  if (p < 0) p += 1
  if (p === 0 && t > 0) p = 1
  if (p <= 0.5) return lerpHex(primary, secondary, p * 2)
  return lerpHex(secondary, glow, (p - 0.5) * 2)
}

function gradientText (text, primary, secondary, glow, phase = 0) {
  const chars = [...String(text)]
  if (!chars.length) return hexToMc(glow) + '▌'

  let out = ''
  for (let i = 0; i < chars.length; i++) {
    const t = phase + (chars.length <= 1 ? 0.5 : i / (chars.length - 1))
    out += hexToMc(sampleGradient(t, primary, secondary, glow)) + chars[i]
  }
  return out + hexToMc(glow) + '▌'
}

function hexToNormalizedRgb (hex) {
  const [r, g, b] = hexToRgb(hex)
  return [r / 255, g / 255, b / 255]
}

module.exports = {
  DEFAULTS,
  normalizeHex,
  hexToMc,
  hexToRgb,
  rgbToHex,
  lerpHex,
  sampleGradient,
  gradientText,
  hexToNormalizedRgb
}