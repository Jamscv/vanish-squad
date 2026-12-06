'use strict'

const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { createSocket } = require('node:dgram')

// Files from the pinned bedrock-protocol 3.61.0 release that legacy scripts patch.
const originals = {
  'handshake/loginVerify.js': 'a9c000a62f3d7e8e16ab9c4838f033f7d8577c136276129c0c8a8acbbc382455',
  'handshake/keyExchange.js': '4437ada4abe641234e29d50b91ff224c1e2e4c35d8f1757b9d266bedd8663dc7',
  'server.js': 'c7f9d44ec60c46973b694008d81d5bfff5a250c571fe30603c9317f021c57516',
  'relay.js': '4dc389c08e748ae413014a074b69a15a0f660cc6856a33119069ca0e8f9b5432'
}

function verifyLibrary () {
  for (const [file, expected] of Object.entries(originals)) {
    const contents = readFileSync(require.resolve(`bedrock-protocol/src/${file}`))
    if (createHash('sha256').update(contents).digest('hex') !== expected) {
      throw new Error('Managed relay requires the original Bedrock library.')
    }
  }
}

function checkPort (address, port) {
  return new Promise((resolve, reject) => {
    const socket = createSocket('udp4')
    socket.once('error', error => { socket.close(); reject(error) })
    socket.bind({ address, port, exclusive: true }, () => socket.close(resolve))
  })
}

module.exports = { verifyLibrary, checkPort }
