import fs from 'node:fs';

let pool = [];
const stats = new Map();

export function parseProxy(raw) {
  const str = String(raw || '').trim();
  if (!str || str.startsWith('#')) return null;

  let m = str.match(/^(\w+):\/\/(?:([^:@/]+):([^@/]+)@)?([^:/]+):(\d+)$/);
  if (m) return { protocol: m[1], host: m[4], port: +m[5], username: m[2], password: m[3] };

  m = str.match(/^([^:\s]+):(\d+):([^:\s]+):(.+)$/);
  if (m) return { protocol: 'http', host: m[1], port: +m[2], username: m[3], password: m[4] };

  m = str.match(/^([^:\s]+):(\d+)$/);
  if (m) return { protocol: 'http', host: m[1], port: +m[2] };

  return null;
}

export const proxyKey = p => `${p.protocol}://${p.username ? `${p.username}:${p.password}@` : ''}${p.host}:${p.port}`;

export const toPlaywright = p => ({
  server: `${p.protocol}://${p.host}:${p.port}`,
  username: p.username || undefined,
  password: p.password || undefined
});

function stat(p) {
  const k = proxyKey(p);
  if (!stats.has(k)) stats.set(k, { ok: 0, fail: 0, bad: 0, cooldownUntil: 0, ip: null });
  return stats.get(k);
}

export function setPool(list) {
  pool = list.map(parseProxy).filter(Boolean);
  pool.forEach(p => stat(p));
  return pool.length;
}

export function loadPool() {
  const parts = [];
  if (process.env.PROXY_FILE && fs.existsSync(process.env.PROXY_FILE)) {
    parts.push(...fs.readFileSync(process.env.PROXY_FILE, 'utf8').split(/\r?\n/));
  }
  if (process.env.PROXY_LIST) parts.push(...process.env.PROXY_LIST.split(/[,\n]/));
  const n = setPool(parts);
  if (n) console.log(`Pool cargado: ${n} proxies`);
  return n;
}

export function poolInfo() {
  return pool.map(p => {
    const s = stat(p);
    return {
      key: proxyKey(p),
      ok: s.ok, fail: s.fail, bad: s.bad, ip: s.ip,
      cooldown: s.cooldownUntil > Date.now() ? Math.ceil((s.cooldownUntil - Date.now()) / 1000) : 0
    };
  });
}

export function markGood(p) {
  if (!p) return;
  const s = stat(p);
  s.ok++; s.fail = 0;
}

export function markBad(p) {
  if (!p) return;
  const s = stat(p);
  s.fail++;
  if (s.fail >= 2) {
    s.bad++;
    s.fail = 0;
    s.cooldownUntil = Date.now() + (Number(process.env.PROXY_COOLDOWN) || 10) * 60000;
  }
}

export function pick(exclude = new Set()) {
  const now = Date.now();
  let candidatos = pool.filter(p => stat(p).cooldownUntil <= now && !exclude.has(proxyKey(p)));
  if (!candidatos.length) {
    candidatos = pool.filter(p => !exclude.has(proxyKey(p)));
    if (!candidatos.length) candidatos = pool;
  }
  if (!candidatos.length) return null;
  candidatos.sort((a, b) => {
    const sa = stat(a), sb = stat(b);
    return (sa.ok + sa.fail) - (sb.ok + sb.fail);
  });
  return candidatos[0];
}

export function size() { return pool.length; }
