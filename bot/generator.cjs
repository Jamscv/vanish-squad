const crypto = require('crypto');

const pick = a => a[crypto.randomInt(a.length)];
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const NOMBRES = ['Alex','Adrian','Alvaro','Andres','Bruno','Carlos','Diego','Eduardo','Enzo','Fran','Gabriel','Hugo','Iker','Ivan','Javier','Joel','Jorge','Lucas','Marc','Mario','Martin','Mateo','Nico','Oscar','Pablo','Raul','Ruben','Samuel','Sergio','Thiago','Tomas','Victor','Aaron','Cristian','Dylan','Erik','Gael','Ian','Leo','Nestor','Rodrigo','Saul','Unai','Xavi'];
const APELLIDOS = ['Garcia','Martinez','Lopez','Sanchez','Perez','Gomez','Fernandez','Ruiz','Diaz','Moreno','Alvarez','Romero','Alonso','Gutierrez','Navarro','Torres','Dominguez','Vazquez','Ramos','Gil','Serrano','Blanco','Molina','Morales','Suarez','Ortega','Delgado','Castro','Ortiz','Rubio','Marin','Sanz','Iglesias','Medina','Cortes','Garrido','Santos','Lozano','Guerrero','Cano'];
const P1 = ['Shadow','Frost','Blaze','Iron','Nova','Pixel','Craft','Dark','Storm','Lava','Ghost','Neon','Turbo','Crimson','Stone','Void','Swift','Wild','Cyber','Rust','Silver','Hollow','Sky','Ash','Cobalt','Ember'];
const P2 = ['Wolf','Miner','Fox','Byte','Craft','Knight','Hawk','Rogue','Spark','Bear','Sniper','Mage','Tiger','Raven','Blade','Golem','Pilot','Drift','Flame','Panda','Owl','Dragon','Shard','Viper','Runner'];
const PALABRAS = ['Creeper','Enderman','Diamond','Obsidian','Beacon','Redstone','Piston','Spawner','Pickaxe','Anvil','Bedrock','Totem','Lantern','Compass','Cauldron','Elytra','Trident','Emerald','Netherite','Quartz','Shulker'];

const PASS_SETS = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%'];

function password() {
  const len = 11 + crypto.randomInt(4);
  const all = PASS_SETS.join('');
  const out = PASS_SETS.map(s => pick(s));
  while (out.length < len) out.push(pick(all));
  return shuffle(out).join('');
}

function gamertag() {
  let t = crypto.randomInt(2) ? pick(PALABRAS) : pick(P1) + pick(P2) + crypto.randomInt(100);
  t = t.replace(/[^A-Za-z0-9_]/g, '').slice(0, 16);
  return t.length < 3 ? t + 'x'.repeat(3 - t.length) : t;
}

function makeIdentity(domain = 'outlook.com') {
  const nombre = pick(NOMBRES);
  const apellido = pick(APELLIDOS);
  const local = crypto.randomInt(2)
    ? `${nombre.toLowerCase()}.${apellido.toLowerCase()}${crypto.randomInt(9000) + 100}`
    : `${nombre.toLowerCase()[0]}.${apellido.toLowerCase()}${crypto.randomInt(900) + 10}`;

  return {
    nombre,
    apellido,
    local,
    email: `${local}@${domain}`,
    password: password(),
    gamertag: gamertag(),
    birth: { day: 1 + crypto.randomInt(28), month: 1 + crypto.randomInt(12), year: 1985 + crypto.randomInt(22) }
  };
}

module.exports = { makeIdentity };
