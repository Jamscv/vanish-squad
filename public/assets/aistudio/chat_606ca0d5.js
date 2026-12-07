'use strict'

const theme = require('./theme')

/** Standard § codes only — §# hex colors can force the glyph/custom font in chat. */
function systemTagColor () {
  const c = theme.primary
  if (typeof c === 'string' && /^§[0-9a-f]$/i.test(c)) return c
  return '§9'
}

function tag () {
  return `${systemTagColor()}[Vanish Proxy]§r§f`
}

/** Unicode arrows/symbols often render in a smaller fallback font in Bedrock chat. */
function normalizeChatAscii (text) {
  return String(text)
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2014|\u2013/g, '-')
    .replace(/\u00BB/g, '>')
    .replace(/\u00B7/g, '.')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
}

function stripFormatting (text) {
  return normalizeChatAscii(text)
    .replace(/[\uF800-\uF8FF]/g, '')
    .replace(/§#[0-9A-Fa-f]{6}/g, '')
    .replace(/§./g, '')
    .replace(/§/g, '')
}

function formatSystemText (text) {
  if (text == null) return ''
  if (typeof text !== 'string') text = String(text)

  const lines = text.split('\n')
  return lines.map((line) => {
    if (!line.trim()) return line
    let body = line
    if (line.includes('[Vanish Proxy]')) {
      const tagEnd = line.indexOf(']§r')
      body = tagEnd === -1 ? line : line.slice(tagEnd + 3)
    }
    return `${tag()} ${stripFormatting(body).trimStart()}`
  }).join('\n')
}

function sendSystemChat (player, text) {
  if (!player || typeof player.queue !== 'function') return
  player.queue('text', {
    type: 'system',
    needs_translation: false,
    category: 0,
    message: formatSystemText(text),
    xuid: '',
    platform_chat_id: '',
    has_filtered_message: false
  })
}

module.exports = {
  sendSystemChat,
  formatSystemText,
  normalizeChatAscii,
  stripFormatting,
  systemTagColor,
  get tag () { return tag() }
}
