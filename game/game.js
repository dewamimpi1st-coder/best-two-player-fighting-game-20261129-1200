// Ember Clash — Duel of the Lantern Peaks
// An original two-player fighting game, written from scratch for the
// make.fun "Make the best two-player fighting game" bounty.
// No assets, no network: every pixel is drawn on canvas, every sound is
// synthesised with WebAudio. Two fighters share one screen, best of 3 rounds.
//
// Controls
//   P1 (Kira, the ember fox):  A/D move, W jump, S block, F jab, G kick, H ember bolt
//   P2 (Bram, the stone badger): arrows move/jump/block, , jab, . kick, / ember bolt
//   Enter/click: start  |  P: pause  |  M: mute  |  R: rematch (on the winner screen)
//   Menu buttons: "TWO PLAYERS" or "VS CPU" (CPU plays P2).
'use strict';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const W = 960, H = 540;
const GROUND_Y = 452;          // top of the arena floor
const GRAVITY = 0.85;
const ROUND_TIME = 60;         // seconds per round
const ROUNDS_TO_WIN = 2;

// ---------------------------------------------------------------- audio
let audioCtx = null;
let muted = false;
function audio() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { audioCtx = null; }
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function tone(freq, dur, type, vol, slideTo) {
  if (muted) return;
  const ac = audio(); if (!ac) return;
  try {
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type || 'square';
    o.frequency.setValueAtTime(freq, ac.currentTime);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), ac.currentTime + dur);
    g.gain.setValueAtTime(vol || 0.12, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
    o.connect(g); g.connect(ac.destination);
    o.start(); o.stop(ac.currentTime + dur);
  } catch (e) { /* audio is best-effort */ }
}
function noiseBurst(dur, vol) {
  if (muted) return;
  const ac = audio(); if (!ac) return;
  try {
    const len = Math.floor(ac.sampleRate * dur);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ac.createBufferSource(); src.buffer = buf;
    const g = ac.createGain(); g.gain.value = vol || 0.2;
    const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900;
    src.connect(f); f.connect(g); g.connect(ac.destination);
    src.start();
  } catch (e) { /* best-effort */ }
}
const sfx = {
  jab()   { noiseBurst(0.07, 0.22); tone(180, 0.07, 'square', 0.10, 90); },
  kick()  { noiseBurst(0.12, 0.30); tone(120, 0.12, 'square', 0.14, 55); },
  block() { tone(420, 0.06, 'triangle', 0.14, 300); },
  bolt()  { tone(720, 0.22, 'sawtooth', 0.10, 180); noiseBurst(0.15, 0.12); },
  jump()  { tone(280, 0.12, 'sine', 0.08, 520); },
  ko()    { noiseBurst(0.5, 0.4); tone(90, 0.5, 'sawtooth', 0.2, 35); },
  round() { tone(520, 0.1, 'square', 0.12); setTimeout(() => tone(780, 0.16, 'square', 0.12), 110); },
  win()   { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone(f, 0.22, 'triangle', 0.14), i * 130)); },
  hit()   { tone(240, 0.05, 'square', 0.10, 140); },
};

// ---------------------------------------------------------------- input
const keys = {};
const pressed = {}; // edge-triggered, consumed by the game loop
window.addEventListener('keydown', (e) => {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].includes(e.key)) e.preventDefault();
  if (!keys[e.code]) pressed[e.code] = true;
  keys[e.code] = true;
  audio();
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
canvas.addEventListener('mousedown', (e) => {
  audio();
  const r = canvas.getBoundingClientRect();
  const x = (e.clientX - r.left) * (W / r.width);
  const y = (e.clientY - r.top) * (H / r.height);
  click(x, y);
});

// ---------------------------------------------------------------- data
const ATTACKS = {
  jab:    { dmg: 6,  range: 64, startup: 4, active: 3, recover: 9,  push: 3,  hitstun: 13, chip: 0, meter: 6,  lunge: 2.2 },
  kick:   { dmg: 11, range: 88, startup: 9, active: 4, recover: 15, push: 7,  hitstun: 19, chip: 1, meter: 10, lunge: 3.4 },
  bolt:   { dmg: 9,  range: 0,  startup: 14, active: 2, recover: 20, push: 5,  hitstun: 16, chip: 2, meter: -25, lunge: 0, projectile: true },
};

function makeFighter(cfg) {
  return {
    name: cfg.name, title: cfg.title,
    color: cfg.color, dark: cfg.dark, light: cfg.light, accent: cfg.accent,
    x: cfg.x, y: GROUND_Y, vx: 0, vy: 0, w: 46, h: 96,
    facing: cfg.facing, hp: 100, meter: 0, rounds: 0,
    state: 'idle',           // idle | walk | jump | crouch | block | attack | hit | blockstun | ko
    stateT: 0,               // frames in current state
    attack: null, attackHit: false, attackPhase: '',
    onGround: true, crouching: false, blocking: false,
    combo: 0, comboT: 0,     // combo this fighter is dealing
    wins: 0,
    _idx: cfg.idx,
    // per-fighter tuning
    speed: cfg.speed, jumpV: cfg.jumpV, kind: cfg.kind,
    flash: 0,                // white hit-flash frames
  };
}

const FIGHTERS = [
  { name: 'KIRA', title: 'the Ember Fox', kind: 'fox', color: '#e8641f', dark: '#8f2f08', light: '#ffb347', accent: '#ffd76a', speed: 3.6, jumpV: -15.5, x: 300, facing: 1, idx: 0 },
  { name: 'BRAM', title: 'the Stone Badger', kind: 'badger', color: '#5b7fa6', dark: '#2e4a66', light: '#a8c8e8', accent: '#d8e8f8', speed: 2.9, jumpV: -14.2, x: 660, facing: -1, idx: 1 },
];

const P1_KEYS = { left: 'KeyA', right: 'KeyD', jump: 'KeyW', block: 'KeyS', jab: 'KeyF', kick: 'KeyG', bolt: 'KeyH' };
const P2_KEYS = { left: 'ArrowLeft', right: 'ArrowRight', jump: 'ArrowUp', block: 'ArrowDown', jab: 'Comma', kick: 'Period', bolt: 'Slash' };

// ---------------------------------------------------------------- game state
const G = {
  mode: 'title',        // title | intro | fight | roundEnd | matchEnd | paused
  modeT: 0,
  cpu: false,           // vs-CPU mode (CPU plays P2)
  round: 1,
  timer: ROUND_TIME * 60,
  timerSec: ROUND_TIME,
  fighters: [makeFighter(FIGHTERS[0]), makeFighter(FIGHTERS[1])],
  projectiles: [],
  particles: [],
  floats: [],           // damage numbers
  shake: 0,
  hitstop: 0,
  slowmo: 0,
  banner: '',
  bannerSub: '',
  bannerT: 0,
  winner: null,
  roundWinner: null,
  prevMode: 'title',
  ai: { think: 0, plan: 'idle', planT: 0 },
  time: 0,              // global frame counter (drives ambient animation)
};

function resetMatch(cpu) {
  G.cpu = !!cpu;
  G.fighters = [makeFighter(FIGHTERS[0]), makeFighter(FIGHTERS[1])];
  G.round = 1;
  G.projectiles = []; G.particles = []; G.floats = [];
  G.shake = 0; G.hitstop = 0; G.slowmo = 0;
  G.winner = null; G.roundWinner = null;
  startRound();
}
function startRound() {
  const a = G.fighters[0], b = G.fighters[1];
  a.x = 300; b.x = 660;
  a.y = b.y = GROUND_Y; a.vx = b.vx = 0; a.vy = b.vy = 0;
  a.hp = b.hp = 100; a.meter = b.meter = 0;
  a.state = b.state = 'idle'; a.stateT = b.stateT = 0;
  a.attack = b.attack = null; a.facing = 1; b.facing = -1;
  a.onGround = b.onGround = true;
  G.projectiles = []; G.particles = []; G.floats = [];
  G.timer = ROUND_TIME * 60; G.timerSec = ROUND_TIME;
  G.suddenDeath = false;
  G.mode = 'intro'; G.modeT = 0;
  G.banner = 'ROUND ' + G.round;
  G.bannerSub = G.fighters[0].name + '  vs  ' + G.fighters[1].name;
  G.bannerT = 0;
  sfx.round();
}
function endRound(winnerIdx) {
  const loser = G.fighters[1 - winnerIdx];
  const winner = G.fighters[winnerIdx];
  G.roundWinner = winnerIdx;
  winner.wins++;
  loser.state = 'ko'; loser.stateT = 0; loser.vx = 0;
  G.mode = 'roundEnd'; G.modeT = 0;
  G.banner = 'K.O.!';
  G.bannerSub = winner.name + ' takes Round ' + G.round;
  G.bannerT = 0;
  G.slowmo = 45; G.shake = 14;
  sfx.ko();
  burst(loser.x, loser.y - 60, loser.color, 26);
}
function endMatch(winnerIdx) {
  G.winner = winnerIdx;
  G.mode = 'matchEnd'; G.modeT = 0;
  const w = G.fighters[winnerIdx];
  G.banner = w.name + ' WINS!';
  G.bannerSub = w.title + ' — champion of the Lantern Peaks';
  G.bannerT = 0;
  sfx.win();
}

// ---------------------------------------------------------------- fx helpers
function burst(x, y, color, n) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, sp = 1 + Math.random() * 6;
    G.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 2, life: 20 + Math.random() * 22, max: 42, color, size: 2 + Math.random() * 4, grav: 0.25 });
  }
}
function sparks(x, y, color, n) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, sp = 2 + Math.random() * 7;
    G.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 8 + Math.random() * 10, max: 18, color, size: 1.5 + Math.random() * 2.5, grav: 0.05 });
  }
}
function addFloat(x, y, text, color) {
  G.floats.push({ x, y, text, color, life: 40 });
}

// ---------------------------------------------------------------- combat
function canAct(f) {
  return f.state === 'idle' || f.state === 'walk' || f.state === 'crouch' || f.state === 'block';
}
function startAttack(f, kind) {
  const def = ATTACKS[kind];
  if (kind === 'bolt' && f.meter < 25) { addFloat(f.x, f.y - 120, 'NEED METER', '#c9a86a'); return; }
  f.attack = kind;
  f.attackHit = false;
  f.attackPhase = 'startup';
  f.state = 'attack';
  f.stateT = 0;
  f.vx = f.facing * def.lunge;
  if (kind === 'bolt') { f.meter -= 25; sfx.bolt(); }
  else if (kind === 'kick') sfx.kick();
}
function attackHitbox(f) {
  // Returns the active hitbox of the attacker's current attack, or null.
  if (f.state !== 'attack' || !f.attack) return null;
  const def = ATTACKS[f.attack];
  const t = f.stateT;
  if (t < def.startup || t >= def.startup + def.active) return null;
  const reach = def.range;
  const y0 = f.y - (f.attack === 'kick' ? 78 : 92);
  const y1 = f.y - 18;
  const x0 = f.facing === 1 ? f.x + f.w / 2 - 6 : f.x - f.w / 2 + 6 - reach;
  return { x: x0, y: y0, w: reach, h: y1 - y0, def, kind: f.attack };
}
function bodyBox(f) {
  const h = f.state === 'crouch' || f.state === 'block' ? 68 : f.h;
  return { x: f.x - f.w / 2, y: f.y - h, w: f.w, h };
}
function boxesOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}
function applyHit(att, def, hb, isProjectile) {
  const foe = G.fighters[1 - att._idx];
  const blocked = foe.blocking && foe.onGround && foe.facing === -att.facing;
  const dmg = blocked ? def.chip : def.dmg;
  foe.hp = Math.max(0, foe.hp - dmg);
  // Landing a hit builds meter (jab +6, kick +10). A bolt's cost is paid
  // once in startAttack; its def.meter is negative and must not charge again.
  if (def.meter > 0) att.meter = Math.min(100, att.meter + def.meter);
  if (blocked) {
    foe.meter = Math.min(100, foe.meter + 4);
    foe.state = 'blockstun'; foe.stateT = 0;
    foe.vx = att.facing * 3.5;
    sparks(hb.x + (att.facing === 1 ? hb.w : 0), hb.y + hb.h / 2, '#ffd76a', 8);
    sfx.block();
    addFloat(foe.x, foe.y - 120, 'BLOCK', '#ffd76a');
  } else {
    foe.state = 'hit'; foe.stateT = 0;
    foe._lastHitstun = def.hitstun;
    foe.vx = att.facing * def.push;
    foe.vy = isProjectile ? -2 : 0;
    foe.flash = 6;
    att.combo++; att.comboT = 150;
    foe.combo = 0;
    const hx = att.facing === 1 ? hb.x + hb.w : hb.x;
    burst(hx, hb.y + hb.h / 2, att.color, 12);
    addFloat(foe.x, foe.y - 130, String(dmg), att.combo > 1 ? '#ff5a3c' : '#fff');
    if (att.combo > 1) addFloat(foe.x, foe.y - 155, att.combo + ' HITS!', '#ff5a3c');
    G.hitstop = def.dmg >= 11 ? 5 : 3;
    G.shake = Math.max(G.shake, def.dmg >= 11 ? 7 : 4);
    sfx.hit();
    if (G.suddenDeath) { endRound(att._idx); return; }
  }
  if (foe.hp <= 0) endRound(att._idx);
}
function spawnBolt(f) {
  G.projectiles.push({
    x: f.x + f.facing * 34, y: f.y - 66, vx: f.facing * 7.5,
    owner: f._idx, color: f.color, life: 90, r: 12,
  });
  sparks(f.x + f.facing * 34, f.y - 66, f.light, 10);
}
function updateProjectiles() {
  for (const p of G.projectiles) {
    p.x += p.vx; p.life--;
    if (Math.random() < 0.6) G.particles.push({ x: p.x, y: p.y + (Math.random() - 0.5) * 14, vx: -p.vx * 0.1, vy: (Math.random() - 0.5) * 1.5, life: 14, max: 14, color: p.color, size: 3, grav: 0 });
    const foe = G.fighters[1 - p.owner];
    const hb = bodyBox(foe);
    if (foe.state !== 'ko' && p.x > hb.x - p.r && p.x < hb.x + hb.w + p.r && p.y > hb.y - p.r && p.y < hb.y + hb.h + p.r) {
      const att = G.fighters[p.owner];
      const box = { x: p.x - p.r, y: p.y - p.r, w: p.r * 2, h: p.r * 2 };
      applyHit(att, ATTACKS.bolt, box, true);
      burst(p.x, p.y, p.color, 14);
      p.life = 0;
    }
    if (p.x < -40 || p.x > W + 40) p.life = 0;
  }
  G.projectiles = G.projectiles.filter((p) => p.life > 0);
}

// ---------------------------------------------------------------- AI (vs CPU)
function aiThink(dt) {
  const ai = G.ai, me = G.fighters[1], foe = G.fighters[0];
  ai.think -= dt;
  if (ai.think > 0) return;
  ai.think = 6 + Math.floor(Math.random() * 8);
  const dist = Math.abs(foe.x - me.x);
  const r = Math.random();
  if (foe.state === 'attack' && dist < 140 && r < 0.45) { ai.plan = 'block'; ai.planT = 20 + Math.random() * 20; return; }
  if (dist > 240 && me.meter >= 25 && r < 0.35) { ai.plan = 'bolt'; ai.planT = 4; return; }
  if (dist > 110) { ai.plan = r < 0.12 ? 'jump' : 'approach'; ai.planT = 24 + Math.random() * 24; return; }
  if (dist <= 110) {
    if (r < 0.45) { ai.plan = 'kick'; ai.planT = 4; }
    else if (r < 0.8) { ai.plan = 'jab'; ai.planT = 4; }
    else if (r < 0.9) { ai.plan = 'retreat'; ai.planT = 18; }
    else { ai.plan = 'block'; ai.planT = 16; }
    return;
  }
}
function aiInput() {
  const ai = G.ai, me = G.fighters[1], foe = G.fighters[0];
  const inp = { left: false, right: false, jump: false, block: false, jab: false, kick: false, bolt: false };
  if (ai.planT > 0) ai.planT--;
  const toward = foe.x > me.x ? 'right' : 'left';
  switch (ai.plan) {
    case 'approach': inp[toward] = true; break;
    case 'retreat': inp[foe.x > me.x ? 'left' : 'right'] = true; break;
    case 'jump': inp[toward] = true; inp.jump = true; break;
    case 'block': inp.block = true; break;
    case 'jab': if (canAct(me)) inp.jab = true; ai.plan = 'idle'; break;
    case 'kick': if (canAct(me)) inp.kick = true; ai.plan = 'idle'; break;
    case 'bolt': if (canAct(me)) inp.bolt = true; ai.plan = 'idle'; break;
    default: break;
  }
  return inp;
}

// ---------------------------------------------------------------- fighter update
function readInput(idx) {
  if (idx === 1 && G.cpu) return aiInput();
  const k = idx === 0 ? P1_KEYS : P2_KEYS;
  return {
    left: !!keys[k.left], right: !!keys[k.right], jump: !!keys[k.jump],
    block: !!keys[k.block],
    jab: !!pressed[k.jab], kick: !!pressed[k.kick], bolt: !!pressed[k.bolt],
  };
}
function updateFighter(f, idx, dt) {
  f._idx = idx;
  f.stateT += dt;
  if (f.flash > 0) f.flash -= dt;
  if (f.comboT > 0) { f.comboT -= dt; if (f.comboT <= 0) f.combo = 0; }
  const foe = G.fighters[1 - idx];
  f.facing = foe.x >= f.x ? 1 : -1;

  if (f.state === 'ko') { f.vx *= 0.9; f.x += f.vx * dt; return; }

  // --- attack state machine
  if (f.state === 'attack' && f.attack) {
    const def = ATTACKS[f.attack];
    const total = def.startup + def.active + def.recover;
    if (f.attack === 'bolt' && f.stateT === def.startup) spawnBolt(f);
    if (!f.attackHit) {
      const hb = attackHitbox(f);
      if (hb && foe.state !== 'ko' && boxesOverlap(hb, bodyBox(foe))) {
        f.attackHit = true;
        applyHit(f, def, hb, false);
      }
    }
    if (f.stateT >= total) { f.state = 'idle'; f.stateT = 0; f.attack = null; f.vx = 0; }
    f.x += f.vx * dt * 0.3;
    f.vx *= 0.9;
    return;
  }
  if (f.state === 'hit') {
    f.x += f.vx * dt; f.vx *= 0.86;
    f.vy += GRAVITY * dt; f.y += f.vy * dt;
    if (f.y >= GROUND_Y) { f.y = GROUND_Y; f.vy = 0; f.onGround = true; }
    const stun = f._lastHitstun || 13;
    if (f.stateT >= stun) { f.state = 'idle'; f.stateT = 0; }
    return;
  }
  if (f.state === 'blockstun') {
    f.x += f.vx * dt; f.vx *= 0.86;
    f.vy += GRAVITY * dt; f.y += f.vy * dt;
    if (f.y >= GROUND_Y) { f.y = GROUND_Y; f.vy = 0; f.onGround = true; }
    if (f.stateT >= 9) { f.state = 'idle'; f.stateT = 0; }
    return;
  }

  // --- free control
  const inp = readInput(idx);
  const speed = f.speed;
  let move = 0;
  if (inp.left) move -= 1;
  if (inp.right) move += 1;
  f.blocking = false; f.crouching = false;
  if (inp.block && f.onGround) {
    f.blocking = true;
    f.state = 'block';
    move = 0;
  } else if (inp.jump && f.onGround) {
    f.vy = f.jumpV; f.onGround = false; f.state = 'jump'; sfx.jump();
  } else if (!f.onGround) {
    f.state = 'jump';
  } else if (move !== 0) {
    f.state = 'walk';
  } else {
    f.state = 'idle';
  }
  // S / Down is the guard key: holding it also crouch-guards.
  if (f.onGround && inp.block) f.crouching = true;

  if (move !== 0 && f.onGround && !f.blocking) f.vx = move * speed;
  else if (f.onGround) f.vx = 0;
  else f.vx = move * speed * 0.8;

  if (f.onGround && canAct(f)) {
    if (inp.jab) startAttack(f, 'jab');
    else if (inp.kick) startAttack(f, 'kick');
    else if (inp.bolt) startAttack(f, 'bolt');
  }

  // --- physics
  f.vy += GRAVITY * dt;
  f.x += f.vx * dt;
  f.y += f.vy * dt;
  if (f.y >= GROUND_Y) { f.y = GROUND_Y; f.vy = 0; f.onGround = true; }
  // arena bounds + body push-apart
  const half = f.w / 2;
  f.x = Math.max(56 + half, Math.min(W - 56 - half, f.x));
  const other = foe;
  const overlap = (f.w / 2 + other.w / 2) - Math.abs(f.x - other.x);
  if (overlap > 0 && Math.abs(f.y - other.y) < 80) {
    const push = overlap / 2 * (f.x < other.x ? -1 : 1);
    f.x += push;
    other.x -= push;
  }
}

// ---------------------------------------------------------------- main update
function update(dt) {
  G.time += dt;
  if (G.hitstop > 0) { G.hitstop -= dt; return; } // frozen frames on impact
  const step = G.slowmo > 0 ? 0.35 : 1;
  if (G.slowmo > 0) G.slowmo -= dt;
  const sdt = dt * step;

  // particles & floats always animate
  for (const p of G.particles) { p.x += p.vx * sdt; p.y += p.vy * sdt; p.vy += p.grav * sdt; p.life -= sdt; }
  G.particles = G.particles.filter((p) => p.life > 0);
  for (const fl of G.floats) { fl.y -= 0.8 * sdt; fl.life -= sdt; }
  G.floats = G.floats.filter((f) => f.life > 0);
  if (G.shake > 0) G.shake = Math.max(0, G.shake - 0.6 * sdt);
  if (G.bannerT < 999) G.bannerT += sdt;

  if (G.mode === 'title') return;
  if (G.mode === 'paused') return;
  if (G.mode === 'matchEnd') return;
  if (G.mode === 'intro') {
    G.modeT += sdt;
    if (G.modeT > 100) { G.mode = 'fight'; G.modeT = 0; G.banner = 'FIGHT!'; G.bannerT = 0; tone(880, 0.18, 'square', 0.14); }
    return;
  }
  if (G.mode === 'roundEnd') {
    G.modeT += sdt;
    updateProjectiles();
    for (let i = 0; i < 2; i++) updateFighter(G.fighters[i], i, sdt);
    if (G.modeT > 150) {
      if (G.fighters[G.roundWinner].wins >= ROUNDS_TO_WIN) endMatch(G.roundWinner);
      else { G.round++; startRound(); }
    }
    return;
  }
  // fight
  G.modeT += sdt;
  if (G.cpu) aiThink(sdt);
  updateProjectiles();
  for (let i = 0; i < 2; i++) updateFighter(G.fighters[i], i, sdt);
  G.timer -= sdt;
  G.timerSec = Math.max(0, Math.ceil(G.timer / 60));
  if (G.timer <= 0) {
    const a = G.fighters[0], b = G.fighters[1];
    if (a.hp === b.hp) { // sudden death: first hit wins — reset timer briefly
      G.timer = 15 * 60;
      G.suddenDeath = true;
      G.banner = 'SUDDEN DEATH'; G.bannerSub = 'next hit wins the round'; G.bannerT = 0;
    } else {
      endRound(a.hp > b.hp ? 0 : 1);
    }
  }
}

// ---------------------------------------------------------------- menu / clicks
const BUTTONS = {
  title: [
    { id: '2p', x: 280, y: 380, w: 180, h: 56, label: 'TWO PLAYERS' },
    { id: 'cpu', x: 500, y: 380, w: 180, h: 56, label: 'VS CPU' },
  ],
  matchEnd: [
    { id: 'rematch', x: 330, y: 400, w: 300, h: 56, label: 'REMATCH  (R)' },
  ],
};
function click(x, y) {
  const list = G.mode === 'title' ? BUTTONS.title : G.mode === 'matchEnd' ? BUTTONS.matchEnd : [];
  for (const b of list) {
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
      if (b.id === '2p') resetMatch(false);
      if (b.id === 'cpu') resetMatch(true);
      if (b.id === 'rematch') resetMatch(G.cpu);
      return;
    }
  }
  if (G.mode === 'title') resetMatch(false);
}
window.addEventListener('keydown', (e) => {
  if (e.code === 'Enter') {
    if (G.mode === 'title') resetMatch(false);
    else if (G.mode === 'matchEnd') resetMatch(G.cpu);
  }
  if (e.code === 'KeyP') {
    if (G.mode === 'fight' || G.mode === 'intro') { G.prevMode = G.mode; G.mode = 'paused'; }
    else if (G.mode === 'paused') { G.mode = G.prevMode; }
  }
  if (e.code === 'KeyM') muted = !muted;
  if (e.code === 'KeyR' && G.mode === 'matchEnd') resetMatch(G.cpu);
  if (e.code === 'Digit1' && G.mode === 'title') resetMatch(false);
  if (e.code === 'Digit2' && G.mode === 'title') resetMatch(true);
});

// ---------------------------------------------------------------- drawing
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function drawBackground() {
  // dusk sky
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#2b1055'); sky.addColorStop(0.45, '#7b2d5e');
  sky.addColorStop(0.75, '#e8641f'); sky.addColorStop(1, '#3a1a2e');
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
  // low sun
  const sg = ctx.createRadialGradient(700, 210, 10, 700, 210, 130);
  sg.addColorStop(0, 'rgba(255,214,120,0.95)'); sg.addColorStop(0.35, 'rgba(255,150,60,0.55)'); sg.addColorStop(1, 'rgba(255,150,60,0)');
  ctx.fillStyle = sg; ctx.fillRect(560, 70, 280, 280);
  ctx.fillStyle = '#ffd76a'; ctx.beginPath(); ctx.arc(700, 210, 34, 0, Math.PI * 2); ctx.fill();
  // stars
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  for (let i = 0; i < 40; i++) {
    const sx = (i * 173) % W, sy = (i * 97) % 150;
    ctx.globalAlpha = 0.3 + 0.4 * Math.abs(Math.sin(G.time * 0.02 + i));
    ctx.fillRect(sx, sy, 2, 2);
  }
  ctx.globalAlpha = 1;
  // mountains
  ctx.fillStyle = '#3a1f4d';
  ctx.beginPath(); ctx.moveTo(0, 330); ctx.lineTo(180, 190); ctx.lineTo(340, 330); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#2c183e';
  ctx.beginPath(); ctx.moveTo(220, 330); ctx.lineTo(430, 150); ctx.lineTo(640, 330); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#241231';
  ctx.beginPath(); ctx.moveTo(560, 330); ctx.lineTo(800, 180); ctx.lineTo(960, 330); ctx.closePath(); ctx.fill();
  // snow caps
  ctx.fillStyle = 'rgba(255,240,220,0.85)';
  ctx.beginPath(); ctx.moveTo(408, 172); ctx.lineTo(430, 150); ctx.lineTo(452, 172); ctx.lineTo(440, 166); ctx.lineTo(430, 178); ctx.lineTo(420, 166); ctx.closePath(); ctx.fill();
  // pagoda silhouette
  ctx.fillStyle = '#1c0d28';
  ctx.fillRect(60, 250, 90, 90);
  ctx.beginPath(); ctx.moveTo(40, 252); ctx.lineTo(105, 222); ctx.lineTo(170, 252); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(48, 212); ctx.lineTo(105, 188); ctx.lineTo(162, 212); ctx.closePath(); ctx.fill();
  ctx.fillRect(98, 168, 14, 22);
  // lanterns (swaying)
  for (let i = 0; i < 5; i++) {
    const lx = 200 + i * 150;
    const sway = Math.sin(G.time * 0.03 + i * 1.7) * 4;
    ctx.strokeStyle = '#1c0d28'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(lx, 0); ctx.lineTo(lx + sway, 92); ctx.stroke();
    const lg = ctx.createRadialGradient(lx + sway, 112, 4, lx + sway, 112, 46);
    lg.addColorStop(0, 'rgba(255,180,80,0.85)'); lg.addColorStop(1, 'rgba(255,120,40,0)');
    ctx.fillStyle = lg; ctx.beginPath(); ctx.arc(lx + sway, 112, 46, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ff5a3c';
    ctx.beginPath(); ctx.ellipse(lx + sway, 112, 13, 17, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffd76a'; ctx.fillRect(lx + sway - 2, 94, 4, 5); ctx.fillRect(lx + sway - 2, 128, 4, 5);
  }
  // arena floor
  const fl = ctx.createLinearGradient(0, GROUND_Y, 0, H);
  fl.addColorStop(0, '#8a5a2e'); fl.addColorStop(0.12, '#6b4423'); fl.addColorStop(1, '#3a2413');
  ctx.fillStyle = fl; ctx.fillRect(0, GROUND_Y, W, H - GROUND_Y);
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  for (let x = 0; x < W; x += 80) ctx.fillRect(x, GROUND_Y + 4, 2, H - GROUND_Y - 4);
  ctx.fillStyle = '#c9a86a'; ctx.fillRect(0, GROUND_Y, W, 4);
  // torii gate behind the fighters
  ctx.fillStyle = '#a33327';
  ctx.fillRect(430, 330, 14, 122); ctx.fillRect(516, 330, 14, 122);
  ctx.fillRect(408, 322, 144, 12); ctx.fillRect(424, 304, 112, 10);
  ctx.fillStyle = '#7c241b'; ctx.fillRect(408, 334, 144, 4);
}
function drawFighter(f) {
  const x = f.x, ground = f.y;
  const crouch = f.state === 'crouch' || f.state === 'block';
  const hScale = crouch ? 0.78 : 1;
  const bob = f.state === 'walk' ? Math.sin(G.time * 0.35) * 2 : Math.sin(G.time * 0.06 + (f._idx || 0) * 2) * 1.5;
  const top = ground - 96 * hScale + bob * 0.4;
  ctx.save();
  ctx.translate(x, 0);
  ctx.scale(f.facing, 1);
  // shadow
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(0, ground + 6, 30, 7, 0, 0, Math.PI * 2); ctx.fill();
  if (f.flash > 0) ctx.filter = 'brightness(2.2)';
  const C = f.color, D = f.dark, L = f.light, A = f.accent;
  if (f.state === 'ko') {
    // lying flat on the ground, knocked out
    ctx.fillStyle = C;
    rr(-32, ground - 20, 64, 20, 10); ctx.fill();
    ctx.fillStyle = f.kind === 'fox' ? '#fff3e0' : L;
    rr(-20, ground - 18, 30, 14, 6); ctx.fill();
    ctx.fillStyle = C;
    ctx.beginPath(); ctx.arc(-38, ground - 12, 14, 0, Math.PI * 2); ctx.fill();
    if (f.kind === 'fox') {
      ctx.beginPath(); ctx.moveTo(-48, ground - 20); ctx.lineTo(-46, ground - 32); ctx.lineTo(-40, ground - 22); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#fff3e0';
      ctx.beginPath(); ctx.moveTo(-50, ground - 12); ctx.lineTo(-52, ground - 6); ctx.lineTo(-44, ground - 8); ctx.closePath(); ctx.fill();
    } else {
      ctx.fillStyle = '#fff'; ctx.fillRect(-44, ground - 22, 6, 12);
    }
    // X eyes
    ctx.strokeStyle = '#1a0f08'; ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-42, ground - 16); ctx.lineTo(-34, ground - 8);
    ctx.moveTo(-34, ground - 16); ctx.lineTo(-42, ground - 8);
    ctx.stroke();
    // legs sticking out
    ctx.fillStyle = D;
    ctx.fillRect(28, ground - 14, 16, 6);
    ctx.fillRect(28, ground - 6, 16, 6);
    // dizzy stars circling the head
    ctx.fillStyle = '#ffd76a';
    for (let i = 0; i < 3; i++) {
      const a = G.time * 0.08 + i * 2.1;
      ctx.beginPath(); ctx.arc(-38 + Math.cos(a) * 22, ground - 34 + Math.sin(a) * 6, 2.5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
    return;
  }
  const legSwing = f.state === 'walk' ? Math.sin(G.time * 0.35) * 10 : 0;
  const airTilt = f.state === 'jump' ? -0.12 : 0;
  ctx.translate(0, top);
  ctx.rotate(airTilt);
  const Hh = 96 * hScale;
  // legs
  ctx.fillStyle = D;
  ctx.fillRect(-14 + legSwing * 0.4, Hh - 26, 11, 26);
  ctx.fillRect(3 - legSwing * 0.4, Hh - 26, 11, 26);
  ctx.fillStyle = '#2a1a12';
  ctx.fillRect(-16 + legSwing * 0.4, Hh - 5, 15, 5);
  ctx.fillRect(1 - legSwing * 0.4, Hh - 5, 15, 5);
  // tail (fox) / back ridge (badger)
  if (f.kind === 'fox') {
    const wag = Math.sin(G.time * 0.12 + f._idx) * 6;
    ctx.fillStyle = C;
    ctx.beginPath(); ctx.moveTo(-12, Hh - 46); ctx.quadraticCurveTo(-38, Hh - 40 + wag, -34, Hh - 14); ctx.quadraticCurveTo(-18, Hh - 22, -10, Hh - 30); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.moveTo(-30, Hh - 20); ctx.quadraticCurveTo(-38, Hh - 14, -34, Hh - 12); ctx.quadraticCurveTo(-24, Hh - 16, -22, Hh - 20); ctx.closePath(); ctx.fill();
  }
  // torso
  ctx.fillStyle = C;
  rr(-15, Hh - 66, 30, 44, 8); ctx.fill();
  ctx.fillStyle = f.kind === 'fox' ? '#fff3e0' : L;
  rr(-10, Hh - 62, 20, 30, 6); ctx.fill();
  // belt
  ctx.fillStyle = '#2a1a12'; ctx.fillRect(-15, Hh - 28, 30, 6);
  ctx.fillStyle = A; ctx.fillRect(-3, Hh - 28, 6, 6);
  // head
  const headY = Hh - 84;
  ctx.fillStyle = C;
  ctx.beginPath(); ctx.arc(4, headY, 15, 0, Math.PI * 2); ctx.fill();
  if (f.kind === 'fox') {
    // ears
    ctx.beginPath(); ctx.moveTo(-6, headY - 10); ctx.lineTo(-2, headY - 26); ctx.lineTo(6, headY - 12); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(8, headY - 12); ctx.lineTo(14, headY - 26); ctx.lineTo(20, headY - 10); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#ffd76a';
    ctx.beginPath(); ctx.moveTo(-3, headY - 13); ctx.lineTo(-1, headY - 21); ctx.lineTo(3, headY - 13); ctx.closePath(); ctx.fill();
    // snout
    ctx.fillStyle = '#fff3e0';
    ctx.beginPath(); ctx.moveTo(8, headY + 2); ctx.lineTo(24, headY + 6); ctx.lineTo(8, headY + 10); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#2a1a12'; ctx.beginPath(); ctx.arc(23, headY + 6, 2.5, 0, Math.PI * 2); ctx.fill();
    // headband
    ctx.fillStyle = '#ffd76a'; ctx.fillRect(-11, headY - 12, 30, 4);
    ctx.fillRect(16, headY - 12, 10, 3); ctx.fillRect(18, headY - 9, 7, 3);
  } else {
    // badger ears + white stripe
    ctx.beginPath(); ctx.moveTo(-8, headY - 11); ctx.lineTo(-4, headY - 20); ctx.lineTo(2, headY - 12); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(8, headY - 12); ctx.lineTo(13, headY - 20); ctx.lineTo(17, headY - 11); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.moveTo(2, headY - 14); ctx.lineTo(8, headY - 14); ctx.lineTo(6, headY + 6); ctx.lineTo(0, headY + 6); ctx.closePath(); ctx.fill();
    // snout
    ctx.fillStyle = '#e8e8e8';
    ctx.beginPath(); ctx.moveTo(6, headY + 2); ctx.lineTo(22, headY + 6); ctx.lineTo(6, headY + 10); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#2a1a12'; ctx.beginPath(); ctx.arc(21, headY + 6, 2.5, 0, Math.PI * 2); ctx.fill();
    // shoulder pads
    ctx.fillStyle = '#8a94a6';
    ctx.beginPath(); ctx.arc(-12, Hh - 62, 8, 0, Math.PI * 2); ctx.fill();
  }
  // eye
  ctx.fillStyle = '#1a0f08';
  const eyeY = headY - 2;
  if (f.state === 'ko') { ctx.fillRect(6, eyeY - 1, 7, 2); ctx.fillRect(9, eyeY - 4, 2, 8); }
  else ctx.beginPath(); ctx.arc(10, eyeY, 2.6, 0, Math.PI * 2); ctx.fill();
  // arms by state
  const armY = Hh - 58;
  ctx.strokeStyle = C; ctx.lineWidth = 8; ctx.lineCap = 'round';
  if (f.state === 'attack' && f.attack === 'jab') {
    ctx.beginPath(); ctx.moveTo(6, armY); ctx.lineTo(34, armY + 2); ctx.stroke();
    ctx.fillStyle = L; ctx.beginPath(); ctx.arc(36, armY + 2, 6, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-4, armY + 8); ctx.lineTo(-14, armY + 14); ctx.stroke();
  } else if (f.state === 'attack' && f.attack === 'kick') {
    // raised leg instead of arm
    ctx.strokeStyle = D; ctx.lineWidth = 9;
    ctx.beginPath(); ctx.moveTo(4, Hh - 26); ctx.lineTo(40, Hh - 52); ctx.stroke();
    ctx.fillStyle = '#2a1a12'; ctx.fillRect(36, Hh - 58, 12, 7);
    ctx.strokeStyle = C; ctx.lineWidth = 8;
    ctx.beginPath(); ctx.moveTo(6, armY); ctx.lineTo(18, armY + 10); ctx.stroke();
  } else if (f.state === 'attack' && f.attack === 'bolt') {
    ctx.beginPath(); ctx.moveTo(6, armY); ctx.lineTo(26, armY - 6); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-2, armY + 6); ctx.lineTo(20, armY - 2); ctx.stroke();
    ctx.fillStyle = A;
    ctx.beginPath(); ctx.arc(30, armY - 8, 5 + Math.sin(G.time * 0.4) * 2, 0, Math.PI * 2); ctx.fill();
  } else if (f.state === 'block' || f.state === 'blockstun') {
    ctx.beginPath(); ctx.moveTo(4, armY); ctx.lineTo(16, armY - 12); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(4, armY + 10); ctx.lineTo(16, armY - 2); ctx.stroke();
    ctx.strokeStyle = A; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(18, armY - 6, 12, -1.2, 1.2); ctx.stroke();
  } else if (f.state === 'hit') {
    ctx.beginPath(); ctx.moveTo(4, armY); ctx.lineTo(-8, armY - 14); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(4, armY + 10); ctx.lineTo(-6, armY + 18); ctx.stroke();
  } else {
    const swing = f.state === 'walk' ? Math.sin(G.time * 0.35) * 6 : Math.sin(G.time * 0.06) * 2;
    ctx.beginPath(); ctx.moveTo(6, armY); ctx.lineTo(14, armY + 16 + swing); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-2, armY + 4); ctx.lineTo(-10, armY + 16 - swing); ctx.stroke();
  }
  ctx.restore();
}
function drawProjectiles() {
  for (const p of G.projectiles) {
    const g = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, 26);
    g.addColorStop(0, '#fff'); g.addColorStop(0.3, p.color); g.addColorStop(1, 'rgba(255,90,40,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(p.x, p.y, 26, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
  }
}
function drawParticles() {
  for (const p of G.particles) {
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
  }
  ctx.globalAlpha = 1;
}
function drawFloats() {
  ctx.textAlign = 'center';
  for (const fl of G.floats) {
    ctx.globalAlpha = Math.min(1, fl.life / 20);
    ctx.font = 'bold 20px "Trebuchet MS", sans-serif';
    ctx.fillStyle = fl.color;
    ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.lineWidth = 4;
    ctx.strokeText(fl.text, fl.x, fl.y);
    ctx.fillText(fl.text, fl.x, fl.y);
  }
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------- HUD & screens
function bar(x, y, w, h, frac, color, flip) {
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  rr(x - 2, y - 2, w + 4, h + 4, 5); ctx.fill();
  ctx.fillStyle = '#3a0d0d';
  rr(x, y, w, h, 4); ctx.fill();
  const bw = Math.max(0, w * frac);
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, '#ffe08a'); g.addColorStop(0.4, color); g.addColorStop(1, '#a31212');
  ctx.fillStyle = g;
  if (flip) { rr(x + w - bw, y, bw, h, 4); ctx.fill(); }
  else { rr(x, y, bw, h, 4); ctx.fill(); }
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.fillRect(x + (flip ? w - bw : 0), y, bw, 4);
}
function meterBar(x, y, w, frac, color, flip) {
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  rr(x - 2, y - 2, w + 4, 12, 5); ctx.fill();
  ctx.fillStyle = '#12203a';
  rr(x, y, w, 8, 4); ctx.fill();
  const bw = Math.max(0, w * frac);
  ctx.fillStyle = color;
  if (flip) { rr(x + w - bw, y, bw, 8, 4); ctx.fill(); }
  else { rr(x, y, bw, 8, 4); ctx.fill(); }
  if (frac >= 0.25) {
    ctx.fillStyle = '#fff'; ctx.font = 'bold 9px "Trebuchet MS", sans-serif';
    ctx.textAlign = flip ? 'right' : 'left';
    ctx.fillText('BOLT READY', flip ? x + w - 4 : x + 4, y + 7);
  }
}
function drawPips(x, y, wins, color) {
  for (let i = 0; i < ROUNDS_TO_WIN; i++) {
    ctx.beginPath(); ctx.arc(x + i * 22, y, 8, 0, Math.PI * 2);
    ctx.fillStyle = i < wins ? color : 'rgba(0,0,0,0.55)';
    ctx.fill();
    ctx.strokeStyle = '#f5e6c8'; ctx.lineWidth = 2; ctx.stroke();
  }
}
function drawHUD() {
  const a = G.fighters[0], b = G.fighters[1];
  bar(24, 18, 380, 22, a.hp / 100, '#ff5a3c', false);
  bar(556, 18, 380, 22, b.hp / 100, '#ff5a3c', true);
  // timer
  ctx.fillStyle = '#1a0f24';
  ctx.beginPath(); ctx.arc(480, 30, 26, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#c9a86a'; ctx.lineWidth = 3; ctx.stroke();
  ctx.fillStyle = G.timerSec <= 10 ? '#ff5a3c' : '#f5e6c8';
  ctx.font = 'bold 26px "Trebuchet MS", sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(G.timerSec), 480, 31);
  ctx.textBaseline = 'alphabetic';
  // names + pips
  ctx.font = 'bold 17px "Trebuchet MS", sans-serif';
  ctx.textAlign = 'left'; ctx.fillStyle = '#fff';
  ctx.fillText(a.name, 26, 60);
  ctx.fillStyle = '#c9a86a'; ctx.font = '13px "Trebuchet MS", sans-serif';
  ctx.fillText(a.title, 90, 60);
  ctx.textAlign = 'right'; ctx.fillStyle = '#fff'; ctx.font = 'bold 17px "Trebuchet MS", sans-serif';
  ctx.fillText(b.name, 934, 60);
  ctx.fillStyle = '#c9a86a'; ctx.font = '13px "Trebuchet MS", sans-serif';
  ctx.fillText(b.title, 870, 60);
  drawPips(30, 78, a.wins, '#ffd76a');
  drawPips(908, 78, b.wins, '#ffd76a');
  // meters
  meterBar(24, 92, 200, a.meter / 100, '#4da6ff', false);
  meterBar(736, 92, 200, b.meter / 100, '#4da6ff', true);
  ctx.fillStyle = '#c9a86a'; ctx.font = '11px "Trebuchet MS", sans-serif';
  ctx.textAlign = 'left'; ctx.fillText('EMBER METER', 24, 114);
  ctx.textAlign = 'right'; ctx.fillText('EMBER METER', 936, 114);
  // combos
  ctx.textAlign = 'left';
  if (a.combo >= 2) {
    ctx.font = 'bold 22px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#ff5a3c';
    ctx.fillText(a.combo + ' HITS!', 30, 160);
  }
  ctx.textAlign = 'right';
  if (b.combo >= 2) {
    ctx.font = 'bold 22px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#ff5a3c';
    ctx.fillText(b.combo + ' HITS!', 930, 160);
  }
}
function drawBanner() {
  if (!G.banner || G.bannerT > 90) return;
  if (G.mode === 'matchEnd') return; // the winner screen draws its own banner
  const t = G.bannerT;
  const alpha = t < 8 ? t / 8 : t > 70 ? Math.max(0, (90 - t) / 20) : 1;
  const scale = t < 10 ? 0.7 + 0.3 * (t / 10) : 1;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(480, 230); ctx.scale(scale, scale);
  ctx.textAlign = 'center';
  ctx.font = 'bold 64px "Trebuchet MS", sans-serif';
  ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.lineWidth = 10;
  ctx.strokeText(G.banner, 0, 0);
  const grad = ctx.createLinearGradient(0, -50, 0, 10);
  grad.addColorStop(0, '#ffe08a'); grad.addColorStop(0.5, '#ff5a3c'); grad.addColorStop(1, '#ffd76a');
  ctx.fillStyle = grad;
  ctx.fillText(G.banner, 0, 0);
  if (G.bannerSub) {
    ctx.font = 'bold 20px "Trebuchet MS", sans-serif';
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.lineWidth = 5;
    ctx.strokeText(G.bannerSub, 0, 36);
    ctx.fillText(G.bannerSub, 0, 36);
  }
  ctx.restore();
}
function drawButton(b, hover) {
  ctx.fillStyle = hover ? '#ff7a2e' : '#c94f16';
  rr(b.x, b.y, b.w, b.h, 10); ctx.fill();
  ctx.strokeStyle = '#ffd76a'; ctx.lineWidth = 3; rr(b.x, b.y, b.w, b.h, 10); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.font = 'bold 22px "Trebuchet MS", sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2 + 1);
  ctx.textBaseline = 'alphabetic';
}
function drawTitle() {
  ctx.fillStyle = 'rgba(10,4,20,0.55)'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.font = 'bold 76px "Trebuchet MS", sans-serif';
  ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.lineWidth = 12;
  ctx.strokeText('EMBER CLASH', 480, 150);
  const grad = ctx.createLinearGradient(0, 80, 0, 160);
  grad.addColorStop(0, '#ffe08a'); grad.addColorStop(0.5, '#ff5a3c'); grad.addColorStop(1, '#ffd76a');
  ctx.fillStyle = grad; ctx.fillText('EMBER CLASH', 480, 150);
  ctx.font = 'bold 24px "Trebuchet MS", sans-serif';
  ctx.fillStyle = '#f5e6c8';
  ctx.fillText('— Duel of the Lantern Peaks —', 480, 190);
  ctx.font = '16px "Trebuchet MS", sans-serif';
  ctx.fillStyle = '#fff';
  ctx.fillText('KIRA the Ember Fox', 300, 250);
  ctx.fillText('BRAM the Stone Badger', 660, 250);
  ctx.fillStyle = '#c9a86a'; ctx.font = '14px "Trebuchet MS", sans-serif';
  ctx.fillText('fast · quick jabs · long-range bolt', 300, 272);
  ctx.fillText('slow · heavy kicks · stone guard', 660, 272);
  ctx.fillStyle = '#f5e6c8'; ctx.font = '15px "Trebuchet MS", sans-serif';
  ctx.fillText('First to win 2 rounds takes the peak. 60 seconds a round.', 480, 320);
  ctx.fillText('Block to guard · build ember meter by landing hits · 25 meter fires a bolt.', 480, 344);
  for (const b of BUTTONS.title) drawButton(b, false);
  ctx.font = '14px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#c9a86a';
  ctx.fillText('P1 — A/D move · W jump · S block · F jab · G kick · H bolt', 480, 462);
  ctx.fillText('P2 — ←/→ move · ↑ jump · ↓ block · , jab · . kick · / bolt', 480, 484);
  ctx.fillText('Enter starts a two-player duel · 1 = two players · 2 = vs CPU · M mute', 480, 508);
}
function drawPaused() {
  ctx.fillStyle = 'rgba(10,4,20,0.7)'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.font = 'bold 56px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#ffd76a';
  ctx.fillText('PAUSED', 480, 250);
  ctx.font = '18px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#f5e6c8';
  ctx.fillText('Press P to resume · M to mute', 480, 300);
}
function drawMatchEnd() {
  const w = G.fighters[G.winner];
  ctx.fillStyle = 'rgba(10,4,20,0.6)'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.font = 'bold 64px "Trebuchet MS", sans-serif';
  const grad = ctx.createLinearGradient(0, 120, 0, 200);
  grad.addColorStop(0, '#ffe08a'); grad.addColorStop(1, '#ff5a3c');
  ctx.fillStyle = grad;
  ctx.fillText(w.name + ' WINS!', 480, 190);
  ctx.font = 'bold 22px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#f5e6c8';
  ctx.fillText(w.title + ' — champion of the Lantern Peaks', 480, 230);
  ctx.font = '18px "Trebuchet MS", sans-serif';
  ctx.fillText('Rounds: ' + G.fighters[0].name + ' ' + G.fighters[0].wins + ' — ' + G.fighters[1].wins + ' ' + G.fighters[1].name, 480, 280);
  ctx.fillText(G.cpu ? 'You beat the CPU. Try a two-player duel next!' : 'A duel for the ages. Run it back!', 480, 320);
  ctx.fillStyle = '#c9a86a'; ctx.font = '15px "Trebuchet MS", sans-serif';
  ctx.fillText('KIRA — fast, quick jabs · BRAM — slow, heavy kicks', 480, 352);
  drawButton(BUTTONS.matchEnd[0], false);
}

// ---------------------------------------------------------------- render + loop
function render() {
  ctx.save();
  if (G.shake > 0) ctx.translate((Math.random() - 0.5) * G.shake, (Math.random() - 0.5) * G.shake);
  drawBackground();
  if (G.mode !== 'title') {
    drawProjectiles();
    // draw the fighter further back first (by y, then x)
    const order = [...G.fighters].sort((a, b) => a.y - b.y);
    for (const f of order) drawFighter(f);
    drawParticles();
    drawFloats();
    drawHUD();
    drawBanner();
    if (G.mode === 'paused') drawPaused();
    if (G.mode === 'matchEnd') drawMatchEnd();
  } else {
    // title: fighters idle on the arena as a living backdrop, flanking the
    // menu buttons so they stay fully visible
    G.fighters.forEach((f, i) => {
      const ox = f.x;
      f.x = i === 0 ? 170 : 790;
      drawFighter(f);
      f.x = ox;
    });
    drawParticles();
    drawTitle();
  }
  ctx.restore();
}
let last = performance.now();
let acc = 0;
function loop(now) {
  const dtMs = Math.min(100, now - last);
  last = now;
  acc += dtMs;
  try {
    while (acc >= 1000 / 60) {
      update(1);
      acc -= 1000 / 60;
    }
    render();
  } catch (err) {
    // Never let one bad frame kill the game: log it and keep the loop alive.
    console.error('ember clash frame error:', err);
    acc = 0;
  }
  // consume edge-triggered presses after the logic ran
  for (const k in pressed) delete pressed[k];
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// ---------------------------------------------------------------- test hooks (used by the play-test driver only)
window.__fight = {
  G,
  start(cpu) { resetMatch(!!cpu); },
  reset() { resetMatch(G.cpu); },
  state() {
    return {
      mode: G.mode, round: G.round, timerSec: G.timerSec,
      p1: { x: Math.round(G.fighters[0].x), hp: G.fighters[0].hp, state: G.fighters[0].state, meter: Math.round(G.fighters[0].meter), wins: G.fighters[0].wins, combo: G.fighters[0].combo },
      p2: { x: Math.round(G.fighters[1].x), hp: G.fighters[1].hp, state: G.fighters[1].state, meter: Math.round(G.fighters[1].meter), wins: G.fighters[1].wins, combo: G.fighters[1].combo },
      projectiles: G.projectiles.length, winner: G.winner,
    };
  },
};
