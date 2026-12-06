'use strict'

function emptyItemNew () {
  return {
    network_id: 0,
    count: 0,
    metadata: 0,
    has_stack_id: false,
    stack_id: 0,
    block_runtime_id: 0,
    extra: {
      has_nbt: false,
      nbt: null,
      can_place_on: [],
      can_destroy: []
    }
  }
}

function normalizeItemNew (item) {
  if (!item || typeof item !== 'object' || !item.network_id) {
    return emptyItemNew()
  }

  return {
    network_id: item.network_id,
    count: item.count ?? 1,
    metadata: item.metadata ?? 0,

    has_stack_id: !!item.has_stack_id,
    stack_id: item.stack_id ?? 0,

    block_runtime_id: item.block_runtime_id ?? 0,

    extra: {
      has_nbt: item?.extra?.has_nbt ?? false,
      nbt: item?.extra?.nbt ?? null,
      can_place_on: item?.extra?.can_place_on ?? [],
      can_destroy: item?.extra?.can_destroy ?? []
    }
  }
}


function sanitizePacketParams (params) {
  if (!params || typeof params !== 'object') return params

  const walk = (obj, seen = new Set()) => {
    if (!obj || typeof obj !== 'object' || seen.has(obj)) return
    if (Buffer.isBuffer(obj) || ArrayBuffer.isView(obj)) return

    seen.add(obj)

    // ensure empty ItemV4 safety field
    if (obj?.network_id !== undefined && obj?.extra_data === undefined) {
      obj.extra_data = Buffer.alloc(0)
    }

    for (const v of Object.values(obj)) walk(v, seen)
  }

  walk(params)
  return params
}

module.exports = {
  emptyItemNew,
  normalizeItemNew,
  sanitizePacketParams
}