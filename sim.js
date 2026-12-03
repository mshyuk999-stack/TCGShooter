// 순수 게임 로직(웹판). Unity/Assets/Scripts/Sim.cs의 JS 포팅 — 규칙을 바꾸면 양쪽을 함께 고친다. 좌표는 픽셀(x 0..1280, y 105..525 섬).
// 브라우저: <script src="sim.js"> → 전역 Sim. Node: require('./sim.js').
(function (root) {
  const C = { W: 1280, H: 720, TOP: 105, BOT: 525, ISLAND_W: 440, TIME: 180, INV: 2, PLAYER_R: 14, BULLET_R: 6, BIG_R: 18, MOVE: 260, DASH: 120, DASH_T: 0.3, INV_CARD: 4, REF_T: 70, REF_EVERY: 5,
    LIVES: 3, MAX_BULLETS: 1000, MANA0: 3, MANA_MAX: 9, HAND: 6, START: 5, TRAPS: 3, RC: [2, 4, 6, 8, 9] };
  const Span = C.BOT - C.TOP, GAP = 70, PI = Math.PI;
  // 난수: 로컬은 Math.random. 온라인은 makeState(decks, seed)로 상태별 시드 PRNG(mulberry32)를 두고, makeState/step 진입 때 rand를 그 상태 것으로 맞춘다(두 PC가 같은 결과)
  let rand = Math.random;
  const mulberry = seed => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
  const dirOf = p => p.dirV || (p.team === 'p1' ? 1 : -1); // team: 'p1'=왼쪽 섬 팀, 'p2'=오른쪽 섬 팀 (1:1에선 id와 같음, 2:2에선 p1·p2=왼쪽, p3·p4=오른쪽)
  const rnd = (a, b) => a + rand() * (b - a);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const cnt = (n, m) => Math.max(1, Math.round(n * m));

  // 함정 발동 조건은 로직이라 코드에 둔다. 나머지 카드 데이터는 cards.csv
  const TrapOn = {
    T01: id => id === 'S01', T02: (id, c) => c.kind === 'atk', T03: id => id === 'S02', T04: id => id === 'R',
    T05: id => id === 'S03', T06: (id, c) => c.kind === 'atk' && !c.zone && c.cost >= 5, T07: id => id === 'HIT', T08: id => id === 'S12',
  };

  // CSV 파서: 따옴표 필드 지원(필드 내 줄바꿈 미지원). 헤더: id,name,cost,kind,exhaust,zone,desc
  function parseCards(text) {
    const d = {};
    for (const line of text.replace(/^﻿/, '').trim().split('\n').slice(1)) {
      const f = []; let sb = '', q = false; const l = line.replace(/\r$/, '');
      for (let i = 0; i < l.length; i++) {
        const ch = l[i];
        if (q) { if (ch === '"') { if (l[i + 1] === '"') { sb += '"'; i++; } else q = false; } else sb += ch; }
        else if (ch === '"') q = true; else if (ch === ',') { f.push(sb); sb = ''; } else sb += ch;
      }
      f.push(sb);
      const kind = f[3] === 'atk' ? 'atk' : f[3] === 'skill' ? 'skill' : 'trap';
      d[f[0]] = { id: f[0], name: f[1], cost: +f[2], kind, exhaust: f[4] === '1', zone: f[5] === '1', fx: f[6], on: kind === 'trap' ? TrapOn[f[0]] : null };
    }
    return d;
  }

  let Cards = {}, Deck = [];
  const Dummy = { kind: 'none', cost: 0 };
  const K = id => Cards[id] || Dummy;
  function init(csv) { Cards = parseCards(csv); Deck = Object.keys(Cards); Sim.Cards = Cards; Sim.Deck = Deck; }

  const islandX = id => id === 'p1' ? [0, C.ISLAND_W] : [C.W - C.ISLAND_W, C.W];
  const enemies = (s, p) => s.players.filter(q => q.team !== p.team && q.lives > 0);
const foe = (s, p) => { const a = s.players[p.fi]; if (a.lives > 0) return a; return s.players.find(q => q.team !== p.team && q.lives > 0) || a; }; // 단일 대상 효과의 상대: 짝(맞은편) 우선, 탈락했으면 살아있는 다른 적
  const mult = el => 1 + 0.2 * Math.min(4, Math.max(0, Math.floor((el - 120) / 15)));
  function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } }
  const later = (s, d, f) => s.q.push({ at: s.el + d, f, cur: s.cur });

  function makeState(decks, opts) { // decks = { p1: [id..], p2: [id..] } (없으면 전 카드), opts.manaX = { p2: 2 } (마나 회복 배율), opts.seed = 정수(온라인: 두 PC가 같은 난수열)
    const s = { rng: opts && opts.seed != null ? mulberry(opts.seed) : Math.random, t: C.TIME, el: 0, q: [], pool: [], free: [], active: 0, spawned: 0, ser: 0, cur: 0, over: false, result: null,
      zones: [], fxs: [], notes: [], pops: [], vfxs: [], smokes: [], ev: [], half: new Map(), cuts: new Map() };
    for (let i = 0; i < C.MAX_BULLETS; i++) s.pool.push({ i, active: false, x: 0, y: 0, vx: 0, vy: 0, ax: 0, ay: 0, ttl: Infinity, home: 0, r: C.BULLET_R, age: 0, cutD: 0, cutX: 0, t0: 0, sl: 0, sm: 0, owner: '', upd: null });
    for (let i = C.MAX_BULLETS - 1; i >= 0; i--) s.free.push(i);
    const four = opts && opts.n === 4;
    const mk = (id, team, fi, yo) => {
      const a = islandX(team);
      const p = { id, team, fi, x: (a[0] + a[1]) / 2, y: (C.TOP + C.BOT) / 2 + yo, dirV: 0, lives: C.LIVES, pend: 0, rc: 0, sel: 0, inv: 0, mana: C.MANA0, freeze: 0, fail: 0, manaX: opts && opts.manaX && opts.manaX[id] || 1, boost: false, copy: false, ref: 0, refAcc: 0,
        deck: (decks && decks[id] || Deck).slice(), hand: [], grave: [], gone: [], traps: [], dash: { t: 0, vx: 0, vy: 0 } };
      shuffle(p.deck);
      for (let i = 0; i < C.START; i++) draw1(p);
      return p;
    };
    rand = s.rng;
    if (four) { s.p1 = mk('p1', 'p1', 2, -90); s.p2 = mk('p2', 'p1', 3, 90); s.p3 = mk('p3', 'p2', 0, -90); s.p4 = mk('p4', 'p2', 1, 90); s.players = [s.p1, s.p2, s.p3, s.p4]; } // 2:2: P1·P2 vs P3·P4, 맞은편(P1↔P3, P2↔P4)이 단일 대상 효과의 상대
    else { s.p1 = mk('p1', 'p1', 1, 0); s.p2 = mk('p2', 'p2', 0, 0); s.players = [s.p1, s.p2]; }
    return s;
  }

  // 탄은 풀에서 재사용. 풀이 비면(상한 1000) null. o = { r, home, ttl, upd }
  function add(s, x, y, vx, vy, owner, o = {}) {
    if (s.half.has(s.cur)) { const h = s.half.get(s.cur); s.half.set(s.cur, h + 1); if (h % 2 === 1) return null; } // T06: 절반 제거
    if (!s.free.length) return null;
    const b = s.pool[s.free.pop()], cut = s.cuts.get(s.cur);
    Object.assign(b, { active: true, x, y, vx, vy, ax: 0, ay: 0, ttl: o.ttl ?? Infinity, home: o.home || 0, owner, r: o.r ?? C.BULLET_R, upd: o.upd || null, sfx: !!o.sfx,
      age: 0, cutD: cut ? cut.d : 0, cutX: cut ? cut.x : 0, sl: 0, t0: 0, sm: 0 });
    s.active++; s.spawned++;
    return b;
  }
  function release(s, b) { b.active = false; s.free.push(b.i); s.active--; }

  // ── 덱/핸드 ──
  function draw1(p, at = -1) {
    if (p.hand.length >= C.HAND) return;
    if (at < 0) at = p.hand.length;
    if (p.deck.length > 0) p.hand.splice(at, 0, p.deck.pop()); else p.pend++;
  }
  const redrawCost = p => C.RC[Math.min(p.rc, C.RC.length - 1)];
  function redraw(s, p) {
    if (p.deck.length > 0 || p.grave.length === 0 || p.mana < redrawCost(p)) return false;
    const ts = springAll(s, p, 'R');
    p.mana -= redrawCost(p); p.rc++; s.ev.push('redraw');
    p.deck = p.grave.slice(); shuffle(p.deck); p.grave = [];
    while (p.pend > 0 && p.deck.length > 0 && p.hand.length < C.HAND) { p.hand.push(p.deck.pop()); p.pend--; }
    if (p.hand.length >= C.HAND) p.pend = 0;
    for (const [t, o] of ts) trap(t, s, o, p);
    return true;
  }

  // ── 이펙트(표시 전용): 파티클 + 확산 링. 최대 400개 ──
  function burst(s, x, y, owner, n, v, life, dir = 0, spread = 2 * PI) {
    for (let i = 0; i < n && s.vfxs.length < 400; i++) {
      const a = dir + (rand() - 0.5) * spread, w = v * (0.4 + rand() * 0.6);
      s.vfxs.push({ x, y, vx: Math.cos(a) * w, vy: Math.sin(a) * w, age: 0, life: life * (0.6 + rand() * 0.8), ring: 0, owner, col: Math.floor(rand() * 3) });
    }
  }
  const ring = (s, x, y, owner, r) => s.vfxs.push({ x, y, vx: 0, vy: 0, age: 0, life: 0.35, ring: r, owner, col: 2 });
  function muzzle(s, id, p) {
    const d = dirOf(p), big = Cards[id].cost >= 5 ? 2 : 1, f = foe(s, p);
    if (id === 'A13' || id === 'A19' || id === 'A10') return;
    if (id === 'A11') { burst(s, C.W / 2, (C.TOP + C.BOT) / 2, p.team, 24, 300, 0.5); ring(s, C.W / 2, (C.TOP + C.BOT) / 2, p.team, 60); }
    else if (id === 'A14') { ring(s, f.x, f.y, p.team, 220); burst(s, f.x, f.y, p.team, 16, 160, 0.5); }
    else { burst(s, p.x + d * 20, p.y, p.team, 8 * big, 240, 0.3, d > 0 ? 0 : PI, 1.4); ring(s, p.x + d * 20, p.y, p.team, 28 * big); }
  }

  // ── 카드 효과 ──
  function col(s, p, n, x, vx, r = C.BULLET_R) {
    const sp = 60 + 2 * r; n = Math.min(n, Math.floor(390 / sp) + 1);
    const h = sp * (n - 1), y0 = Math.min(C.BOT - h / 2, Math.max(C.TOP + h / 2, p.y)) - h / 2;
    for (let i = 0; i < n; i++) add(s, x, y0 + i * sp, vx, 0, p.team, { r });
  }
  function wobble(s, p, both) {
    const d = dirOf(p), n = 5;
    for (let k = 0; k < n; k++) {
      const y0 = C.TOP + 60 + (k + 0.5) * (Span - 120) / n, A = rnd(25, 55), w = rnd(2, 4), ph = rnd(0, 7), A2 = rnd(10, 30), w2 = rnd(5, 8), ph2 = rnd(0, 7), wx = rnd(2, 4), phx = rnd(0, 7);
      add(s, p.x + d * 30, y0, d * 200, 0, p.team, { r: C.BIG_R, upd: b => {
        b.y = y0 + A * Math.sin(w * b.age + ph) + A2 * Math.sin(w2 * b.age + ph2);
        if (both) b.vx = d * (200 + 120 * Math.sin(wx * b.age + phx));
        return true;
      } });
    }
  }
  function fire(s, id, who, m, inp, twice) {
    effect(id, s, who, m, inp); muzzle(s, id, who);
    if (!twice) return;
    let v = 0; for (const b of s.pool) if (b.active && b.age === 0 && b.owner === who.team) v = Math.max(v, Math.hypot(b.vx, b.vy));
    const snap = { id: who.id, team: who.team, fi: who.fi, dirV: dirOf(who), x: who.x, y: who.y };
    later(s, v > 0 ? 60 / v : 0.3, () => { effect(id, s, snap, m, inp); muzzle(s, id, snap); });
  }

  function effect(id, s, p, m, inp) {
    const d = dirOf(p), pl = p, f = foe(s, p);
    switch (id) {
      case 'A01': col(s, p, cnt(15, m), p.x + d * 20, d * 300); break;
      case 'A02': for (let k = 0; k < 2; k++) col(s, p, cnt(15, m), p.x + d * (20 + k * 45), d * 300); break;
      case 'A03': col(s, p, cnt(10, m), p.x + d * 20, d * 420, C.BIG_R); break;
      case 'A04': { const n = Math.min(cnt(10, m), 10);
        for (let i = 0; i < n; i++) { const a = (i / (n - 1) - 0.5) * PI / 2; add(s, p.x, p.y, Math.cos(a) * d * 240, Math.sin(a) * 240, p.team); } break; }
      case 'A05': { const n = cnt(20, m), g = C.TOP + rand() * (Span - GAP), ox = p.x + d * 30;
        for (let i = 0; i < n; i++) { const y = C.TOP + (i + 0.5) * Span / n;
          if (y < g || y >= g + GAP) later(s, i * 1.2 / n, () => add(s, ox, y, d * 160, 0, p.team)); } break; }
      case 'A06': { const n = cnt(20, m), ox = p.x + d * 30; let g1 = rnd(C.TOP, C.BOT - 4 * GAP), g2 = rnd(g1 + 3 * GAP, C.BOT - GAP); if (rand() < 0.5) [g1, g2] = [g2, g1]; // 간격 >= 3*GAP 보장(재추첨 루프는 가운데 값에서 무한 반복)
        const shift = y => g2 > g1 ? (y >= g1 + GAP && y < g2 + GAP ? -GAP : 0) : (y >= g2 && y < g1 ? GAP : 0);
        for (let i = n - 1; i >= 0; i--) {
          const y = C.TOP + (i + 0.5) * Span / n; if (y >= g1 && y < g1 + GAP) continue;
          const sh = shift(y);
          later(s, (n - 1 - i) * 1.2 / n, () => add(s, ox, y, d * 160, 0, p.team, { upd: b => {
            if (sh !== 0 && b.sl === 0 && (b.x - C.W / 2) * d >= 0) { b.sl = 1; b.t0 = b.age; b.vy = sh / 0.3; }
            else if (b.sl === 1 && b.age - b.t0 >= 0.3) { b.sl = 2; b.vy = 0; }
            return true;
          } }));
        } break; }
      case 'A07': { const n = cnt(1, m); for (let i = 0; i < n; i++) add(s, p.x, p.y + (i - (n - 1) / 2) * 30, d * 200, 0, p.team, { home: 200, ttl: 6 }); break; }
      case 'A08': for (let i = 0; i < cnt(15, m); i++) { const a = (rand() - 0.5) * 0.9, v = 180 + rand() * 100; add(s, p.x, p.y, Math.cos(a) * d * v, Math.sin(a) * v, p.team); } break;
      case 'A09': add(s, p.x + d * 20, p.y, d * 220, 0, p.team, { sfx: true, upd: b => {
        if ((b.x - C.W / 2) * d < 0) return true;
        burst(s, b.x, b.y, b.owner, 14, 220, 0.4); ring(s, b.x, b.y, b.owner, 40);
        const n = cnt(16, m); for (let i = 0; i < n; i++) { const a = (d > 0 ? 0 : PI) + ((i + 0.5) / n - 0.5) * PI; add(s, b.x, b.y, Math.cos(a) * 200, Math.sin(a) * 200, b.owner); }
        return false;
      } }); break;
      case 'A10': { const n = cnt(15, m), ab = islandX(f.team); for (let i = 0; i < n; i++) later(s, i / n, () => add(s, rnd(ab[0] + 10, ab[1] - 10), C.TOP, 0, 240, p.team)); break; }
      case 'A11': { const n = cnt(75, m), fwd = d > 0 ? 0 : PI, ox = C.W / 2, oy = (C.TOP + C.BOT) / 2;
        for (let i = 0; i < n; i++) later(s, i * 3 / n, () => { const a = fwd + i * 6 * PI / n; add(s, ox, oy, Math.cos(a) * 220, Math.sin(a) * 220, p.team); }); break; }
      case 'A12': { const rows = 7, cols = Math.ceil(cnt(40, m) / rows), ox = p.x + d * 30;
        const prof = t => t < 1.5 ? 90 : t < 2.3 ? 0 : Math.min(280, 90 + (t - 2.3) * 180);
        for (let c = 0; c < cols; c++) later(s, c * 0.5, () => { for (let r = 0; r < rows; r++)
          add(s, ox, C.TOP + (r + 0.5) * Span / rows, d * 90, 0, p.team, { upd: b => { b.vx = d * prof(b.age); return true; } }); }); break; }
      case 'A13': { const n = cnt(6, m), st = 34; s.fxs.push({ x: p.team === 'p1' ? C.ISLAND_W : 0, y: f.y - (n - 1) / 2 * st - 12, w: C.W - C.ISLAND_W, h: (n - 1) * st + 24, hot: s.el + 1, until: s.el + 2, owner: p.team, lit: false }); break; }
      case 'A14': { const n = Math.min(cnt(12, m), 15);
        for (let i = 0; i < n; i++) { const a = i / n * 2 * PI, c = Math.cos(a), sn = Math.sin(a); const b = add(s, f.x + c * 220, f.y + sn * 220, -c * 80, -sn * 80, p.team); if (b) { b.cutD = -d; b.cutX = C.W / 2; } } break; }
      case 'A15': { const n = cnt(60, m);
        for (let i = 0; i < n; i++) later(s, i * 3 / n, () => { const a = (rand() - 0.5) * 0.8, v = rnd(220, 320); add(s, p.x, p.y, Math.cos(a) * d * v, Math.sin(a) * v, p.team); }); break; }
      case 'A16': { const n = cnt(22, m), gap = 0.2 * Span, sp = (Span - gap) / n, ox = p.x + d * 30; let g0 = null;
        for (const t of [0, 1, 2]) { let g; do g = C.TOP + rnd(0, Span - gap); while (g0 !== null && Math.abs(g - g0) < 160); g0 = g;
          for (let i = 0; i < n; i++) { let y = C.TOP + (i + 0.5) * sp; if (y >= g) y += gap; later(s, t, () => add(s, ox, y, d * 200, 0, p.team)); } } break; }
      case 'A19': for (let i = 0; i < 4; i++) later(s, i, () => { for (const dd of i === 0 ? [0] : [-1, 1])
        s.fxs.push({ x: p.team === 'p1' ? C.ISLAND_W : 0, y: (C.TOP + C.BOT) / 2 + dd * i * 60 - 7, w: C.W - C.ISLAND_W, h: 14, hot: s.el + 1, until: s.el + 2, owner: p.team, lit: false }); }); break;
      case 'A17': wobble(s, p, false); break;
      case 'A18': wobble(s, p, true); break;
      case 'S01': pl.mana = Math.min(C.MANA_MAX, pl.mana + 3); break;
      case 'S02': { const L = Math.hypot(inp.dx, inp.dy), k = C.DASH / C.DASH_T;
        pl.dash = L > 0 ? { t: C.DASH_T, vx: inp.dx / L * k, vy: inp.dy / L * k } : { t: C.DASH_T, vx: d * k, vy: 0 };
        pl.inv = Math.max(pl.inv, C.DASH_T); break; }
      case 'S03': pl.boost = true; break;
      case 'S04': draw1(pl); draw1(pl); break;
      case 'S05': s.zones.push({ id: p.team, f: 0.5, until: s.el + 5 }); break;
      case 'S06': f.mana = Math.max(0, f.mana - 2); break;
      case 'S07': s.zones.push({ id: f.team, f: 2, until: s.el + 5 }); break;
      case 'S08': { const n = pl.hand.length; pl.grave.push(...pl.hand); pl.hand = []; for (let i = 0; i < n - 1; i++) draw1(pl); break; }
      case 'S09': { const ab = islandX(p.team); for (const x of s.pool) if (x.active && x.owner !== p.team && x.x >= ab[0] && x.x <= ab[1]) release(s, x); break; }
      case 'S10': f.freeze = Math.max(f.freeze, 1.5); break;
      case 'S11': pl.copy = true; break;
      case 'S13': pl.ref = C.REF_T; break;
      case 'S12': pl.inv = Math.max(pl.inv, C.INV_CARD); break;
    }
  }

  function trap(id, s, o, a) {
    switch (id) {
      case 'T01': a.mana = Math.max(0, a.mana - 3); break;
      case 'T02': { const d = a.team === 'p1' ? -1 : 1;
        for (let i = 0; i < 5; i++) add(s, C.W / 2, a.y + (i - 2) * 30, d * 260, 0, o.team); break; }
      case 'T03': a.freeze = Math.max(a.freeze, 1); break;
      case 'T04': if (a.hand.length > 0) { const i = Math.floor(rand() * a.hand.length); a.grave.push(a.hand[i]); a.hand.splice(i, 1); } break;
      case 'T07': for (let i = 0; i < 12; i++) { const t = i / 12 * 2 * PI; add(s, o.x, o.y, Math.cos(t) * 220, Math.sin(t) * 220, o.team); } break;
      case 'T08': a.inv /= 2; break;
    }
  }

  // 조건에 맞는 함정을 무덤(소멸이면 소멸 더미)으로 보내고 알림. 발동한 함정 id 반환
  function springTraps(s, o, id) {
    const ts = o.traps.filter(t => Cards[t].on(id, K(id)));
    for (const t of ts) {
      o.traps.splice(o.traps.indexOf(t), 1); (Cards[t].exhaust ? o.gone : o.grave).push(t);
      s.notes.push({ txt: `${o.id.toUpperCase()} 함정: ${Cards[t].name} — ${Cards[t].fx}`, victim: o.team === 'p1' ? 'p2' : 'p1', until: s.el + 3 });
    }
    return ts;
  }
  // 상대 팀 전원의 함정 중 조건에 맞는 것을 발동 처리 → [[함정id, 주인], ...]
  const springAll = (s, p, id) => { const out = []; for (const o of enemies(s, p)) for (const t of springTraps(s, o, id)) out.push([t, o]); return out; };
  function hit(s, t) {
    if (t.inv > 0 || t.lives <= 0) return;
    t.lives--; t.inv = C.INV; s.ev.push('hit'); s.pops.push({ x: t.x, y: t.y, until: s.el + 1 });
    burst(s, t.x, t.y, foe(s, t).team, 22, 320, 0.5); ring(s, t.x, t.y, foe(s, t).team, 50);
    for (const x of springTraps(s, t, 'HIT')) trap(x, s, t, foe(s, t));
  }

  const playCard = (s, p, i, inp) => i >= 0 && i < p.hand.length && playCore(s, p, p.hand[i], i, inp, false);
  const playFree = (s, p, id, inp) => playCore(s, p, id, -1, inp, true);
  function playCore(s, p, id, i, inp, free) {
    const c = Cards[id];
    if (c.kind === 'trap' && p.traps.length >= C.TRAPS) {
      const full = '함정 칸이 가득 찼습니다';
      s.notes = s.notes.filter(n => !(n.victim === p.team && n.txt === full)); // 연타해도 한 줄만
      s.notes.push({ txt: full, victim: p.team, until: s.el + 1.5 });
      return false;
    }
    if (!free && p.mana < c.cost) return false;
    if (!free) { p.mana -= c.cost; p.hand.splice(i, 1); }
    if (c.kind === 'trap') p.traps.push(id);
    else if (!free) (c.exhaust ? p.gone : p.grave).push(id);
    const o = foe(s, p), ts = springAll(s, p, id), tid = ts.map(x => x[0]);
    s.cur = ++s.ser;
    if (tid.includes('T06')) s.half.set(s.cur, 0);
    if (!tid.includes('T05')) {
      const m = mult(s.el), bullet = c.kind === 'atk' && !c.zone, twice = bullet && p.boost;
      if (twice) p.boost = false;
      if (c.kind !== 'trap') fire(s, id, p, m, inp, twice); else muzzle(s, id, p);
      if (bullet && p.copy && id !== 'A14') { // A14는 상대 둘레 링이라 뒤쪽 복사 불가(복사본이 중앙선 컷에 전부 지워졌음) → 버프 유지
        p.copy = false;
        const d = -dirOf(p), orig = s.cur; s.cur = ++s.ser;
        s.cuts.set(s.cur, { x: C.W / 2, d });
        if (s.half.has(orig)) s.half.set(s.cur, 0);
        fire(s, id, { id: p.id, team: p.team, fi: p.fi, dirV: d, x: o.team === 'p1' ? 20 : C.W - 20, y: p.y }, m, inp, false); // 강화는 정방향만 2배, 복사본(반대방향)은 1배
      }
    }
    s.cur = 0;
    for (const [t, ow] of ts) trap(t, s, ow, p);
    s.ev.push(c.kind);
    if (!free) draw1(p, i);
    return true;
  }

  const newInp = () => ({ dx: 0, dy: 0, sel: -1, redraw: false });

  function step(s, dt, ...inps) { // 입력은 s.players 순서대로 (1:1은 inp1, inp2 / 2:2는 inp1..inp4)
    if (s.over) return;
    rand = s.rng;
    const rate = s.el < 60 ? 0.5 : 1;
    s.t = Math.max(0, s.t - dt); s.el += dt;
    const live = a => a.filter(z => z.until > s.el);
    s.zones = live(s.zones); s.fxs = live(s.fxs); s.notes = live(s.notes); s.pops = live(s.pops);
    for (let qi = 0; qi < s.q.length; qi++) { const e = s.q[qi]; if (e.at <= s.el) { s.cur = e.cur; e.f(); } }
    s.cur = 0;
    s.q = s.q.filter(e => e.at > s.el);
    for (let pi = 0; pi < s.players.length; pi++) {
      const p = s.players[pi], inp = inps[pi] || newInp();
      if (p.lives <= 0) continue; // 탈락한 플레이어는 행동 불가
      const ab = islandX(p.team), r = C.PLAYER_R, d = p.dash, il = Math.max(1, Math.hypot(inp.dx, inp.dy)); // 대각선도 같은 속도
      let vx = inp.dx / il * C.MOVE, vy = inp.dy / il * C.MOVE, mdt = dt;
      if (d.t > 0) { mdt = Math.min(dt, d.t); vx = d.vx; vy = d.vy; d.t -= mdt; } // 남은 시간만큼만 이동
      if (p.freeze > 0) { vx = vy = 0; d.t = 0; p.freeze = Math.max(0, p.freeze - dt); }
      p.x = Math.min(ab[1] - r, Math.max(ab[0] + r, p.x + vx * mdt));
      p.y = Math.min(C.BOT - r, Math.max(C.TOP + r, p.y + vy * mdt));
      p.inv = Math.max(0, p.inv - dt);
      p.mana = Math.min(C.MANA_MAX, p.mana + rate * p.manaX * dt);
      if (p.ref > 0) { const u = Math.min(dt, p.ref); p.ref -= u; p.refAcc += u; for (; p.refAcc >= C.REF_EVERY; p.refAcc -= C.REF_EVERY) p.mana = Math.min(C.MANA_MAX, p.mana + 1); if (p.ref <= 0) p.refAcc = 0; }
      if (inp.sel >= C.HAND) inp.sel = -1; // 7번째 칸은 '다음 카드' 표시용 — 선택·발동 불가
      const again = inp.sel >= 0 && inp.sel === p.sel;
      if (inp.sel >= 0) p.sel = inp.sel;
      p.fail = Math.max(0, p.fail - dt);
      if (again && !playCard(s, p, Math.min(p.sel, p.hand.length - 1), inp)) { p.fail = 0.4; s.ev.push('fail'); }
      if (inp.redraw) redraw(s, p);
    }
    const en1 = s.players.filter(q => q.team === 'p1' && q.lives > 0), en2 = s.players.filter(q => q.team === 'p2' && q.lives > 0);
    for (const b of s.pool) {
      if (!b.active) continue;
      const en = b.owner === 'p1' ? en2 : en1; // 이 탄이 맞출 수 있는 상대 팀의 생존자들
      b.age += dt;
      if (b.upd && !b.upd(b)) { release(s, b); continue; }
      if (b.home > 0) {
        let tgt = en[0]; for (const q of en) if ((q.x - b.x) ** 2 + (q.y - b.y) ** 2 < (tgt.x - b.x) ** 2 + (tgt.y - b.y) ** 2) tgt = q;
        if (!tgt) continue;
        const dx = tgt.x - b.x, dy = tgt.y - b.y; let L = Math.hypot(dx, dy); if (L === 0) L = 1; const k = Math.min(1, 3 * dt);
        b.vx += (dx / L * b.home - b.vx) * k; b.vy += (dy / L * b.home - b.vy) * k;
      }
      b.vx += b.ax * dt; b.vy += b.ay * dt;
      let f = 1;
      for (const z of s.zones) { const za = islandX(z.id); if (b.x >= za[0] && b.x <= za[1]) f *= z.f; }
      b.x += b.vx * dt * f; b.y += b.vy * dt * f;
      if ((b.sm -= dt) <= 0 && s.smokes.length < 600) { b.sm = 0.06; s.smokes.push({ x: b.x - b.vx * 0.02, y: b.y - b.vy * 0.02, r: b.r * 0.8, age: 0, life: 0.54 + rand() * 0.24, owner: b.owner }); } // 연기 꼬리(표시 전용)
      const outside = (b.x < -20 && b.vx <= 0) || (b.x > C.W + 20 && b.vx >= 0) || (b.y < C.TOP - 20 && b.vy <= 0) || (b.y > C.BOT + 20 && b.vy >= 0);
      if ((b.ttl -= dt) <= 0 || outside || (b.cutD !== 0 && (b.x - b.cutX) * b.cutD >= 0)) { release(s, b); continue; }
      const rr = C.PLAYER_R + b.r; let hitP = null;
      for (const q of en) { const ex = b.x - q.x, ey = b.y - q.y; if (ex * ex + ey * ey <= rr * rr) { hitP = q; break; } }
      if (!hitP) continue;
      hit(s, hitP);
      release(s, b);
    }
    for (const q of s.smokes) q.age += dt;
    s.smokes = s.smokes.filter(q => q.age < q.life);
    for (const q of s.vfxs) { q.age += dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= 1 - 3 * dt; q.vy *= 1 - 3 * dt; }
    s.vfxs = s.vfxs.filter(q => q.age < q.life);
    for (const f of s.fxs) {
      if (!f.owner || s.el < f.hot) continue;
      if (!f.lit) { f.lit = true; burst(s, f.owner === 'p1' ? f.x : f.x + f.w, f.y + f.h / 2, f.owner, 18, 420, 0.4, f.owner === 'p1' ? 0 : PI, 1.2); }
      burst(s, rnd(f.x, f.x + f.w), f.y + rand() * f.h, f.owner, 2, 120, 0.3, -PI / 2, 3); // 빔을 따라 튀는 불꽃
      const r = C.PLAYER_R;
      for (const t of f.owner === 'p1' ? en2 : en1) if (t.x + r >= f.x && t.x - r <= f.x + f.w && t.y + r >= f.y && t.y - r <= f.y + f.h) hit(s, t);
    }
    const alive = tm => s.players.some(q => q.team === tm && q.lives > 0), tl = tm => s.players.reduce((a, q) => a + (q.team === tm ? Math.max(0, q.lives) : 0), 0);
    if (!alive('p1') || !alive('p2') || s.t === 0) { // 한 팀이 전원 탈락하면 종료, 시간 종료 시 팀 생명 합이 많은 쪽 승
      s.over = true; s.ev.push('over');
      s.result = tl('p1') === tl('p2') ? 'draw' : tl('p1') > tl('p2') ? 'p1' : 'p2';
    }
  }

  // ── AI 난이도 ──
  // react: 이동 재판단 주기(s, 클수록 반응이 느림) · lapse: 판단을 놓칠 확률 · hor: 탄 궤적 예측 시간 · sight: 보는 거리 · plan2: 2단계 경로 탐색
  // margin: 여유 거리 · laser: 레이저 예고를 미리 피하는 선행 시간(0이면 발사된 뒤에야 반응) · think: 카드 판단 주기 · smart: 카드 운용 정교도(0~2) · mana: 마나 회복 배율
  const LEVELS = {
    normal: { name: '보통',   react: 0.8, lapse: 0.55, hor: 0.2, sight: 100, plan2: false, exact: false, margin: 0, laser: 0,   think: [0.6, 1.1],  smart: 0, mana: 1 },
    hard:   { name: '어려움', react: 0.32, lapse: 0.2, hor: 0.45, sight: 220, plan2: false, exact: false, margin: 0, laser: 0.5, think: [0.4, 0.9],  smart: 1, mana: 1 },
    hell:   { name: '지옥',   react: 0,    lapse: 0,    hor: 1.30, sight: 800, plan2: true,  exact: true,  margin: 8, laser: 1.2, think: [0.25, 0.6], smart: 2, mana: 2 },
  };

  // AI 덱 편성: 보통=공격 4장 보장 + 랜덤 / 어려움=마나 곡선(저·중·고코스트 공격)+보조+함정 / 지옥=회피·충전·무적 핵심 + 고위협 공격
  function aiDeck(level, size = 10) {
    const all = Object.keys(Cards).filter(id => id !== 'S08'), out = [];
    const pick = (pool, n) => { const a = pool.filter(id => Cards[id] && !out.includes(id)); shuffle(a); for (const id of a.slice(0, n)) out.push(id); };
    const spec = {
      normal: [[all.filter(id => Cards[id].kind === 'atk'), 4]],
      hard: [[['A01', 'A02', 'A03', 'A04', 'A17'], 2], [['A05', 'A06', 'A07', 'A08', 'A09', 'A10', 'A18'], 2], [['A11', 'A12', 'A13', 'A14', 'A19'], 1],
        [['S01'], 1], [['S02', 'S03', 'S05', 'S06', 'S07', 'S10', 'S11'], 2], [['T01', 'T02', 'T03', 'T06', 'T07', 'T08'], 2]],
      hell: [[['A02', 'A03', 'A04', 'A17'], 2], [['A05', 'A06', 'A07', 'A09', 'A10', 'A18'], 2], [['A11', 'A12', 'A13', 'A14', 'A19', 'A15'], 1],
        [['S01'], 1], [['S02'], 1], [['S12'], 1], [['S03', 'S10', 'S11', 'S05'], 1], [['T07', 'T02', 'T03', 'T01'], 1]],
    }[level] || [];
    for (const [pool, n] of spec) pick(pool, n);
    pick(all, size);
    return out.slice(0, size);
  }

  // ── AI: 이동=탄 궤적 예측 회피(난이도별 반응 주기·예측 시간·실수), 카드=난이도별 주기로 판단 ──
  const newAi = (level = 'hard') => ({ next: 0, pick: -1, lv: LEVELS[level] || LEVELS.hard });
  const DIRS = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

  function aiMove(s, p, o, ai) {
    const L = ai.lv, ab = islandX(p.team), R = C.PLAYER_R, mv = ai.mv || (ai.mv = { dx: 0, dy: 0, until: -1, danger: 1e9 });
    // 배회: 위협이 없으면 상대 x에서 먼 쪽(자기 섬 바깥쪽)을 오가며 이동 + 무작위 멈춤. 위협이 있으면 회피 입력이 우선
    const wd = ai.w || (ai.w = { until: 0, tx: p.x, ty: p.y, idle: false });
    if (s.el + 5 < wd.until) wd.until = 0; // 재시작 대비
    if (s.el >= wd.until) {
      if (!wd.idle && rand() < 0.35) { wd.idle = true; wd.until = s.el + rnd(0.3, 1.1); } // 이동 중 가끔 멈춤
      else {
        wd.idle = false; wd.until = s.el + rnd(0.5, 1.6);
        const away = p.x >= o.x ? 1 : -1, far = away > 0 ? ab[1] - R : ab[0] + R, span = ab[1] - ab[0] - 2 * R;
        wd.tx = far - away * rnd(0, 0.6) * span; // 상대와 먼 쪽 60% 구간에서 목표 선택
        wd.ty = rnd(C.TOP + R, C.BOT - R);
      }
    }
    if (s.el + 5 < mv.until) mv.until = -1;
    if (s.el < mv.until) return mv; // 반응 지연: 다음 판단 시각까지 이전 입력 유지
    mv.until = s.el + L.react;
    if (L.lapse > 0 && rand() < L.lapse) return mv; // 판단을 놓침(이전 입력 유지)

    const bs = s.pool.filter(x => x.active && x.owner === o.team && (x.x - p.x) ** 2 + (x.y - p.y) ** 2 < L.sight * L.sight);
    const ls = s.fxs.filter(f => f.owner === o.team && (s.el >= f.hot || f.hot - s.el <= L.laser)); // 아직 예고 전인 레이저는 선행 시간 안에서만 의식
    const n = bs.length, DT = 0.05, N = Math.max(1, Math.round((ls.length ? Math.max(L.hor, L.laser) : L.hor) / DT)), K1 = 5;
    const bx = new Float32Array((N + 1) * n), by = new Float32Array((N + 1) * n), rr = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const b = bs[i]; rr[i] = b.r + R;
      if (L.exact && b.upd && !b.sfx) { // 흔들림·가감속·빈틈 이동 탄: 탄의 갱신 함수를 복사본에 돌려 실제 궤적을 예측(부작용 있는 탄은 제외)
        const c = Object.assign({}, b);
        for (let k = 0; k <= N; k++) { bx[k * n + i] = c.x; by[k * n + i] = c.y; c.age += DT; c.upd(c); c.x += c.vx * DT; c.y += c.vy * DT; }
      } else for (let k = 0; k <= N; k++) { bx[k * n + i] = b.x + b.vx * k * DT; by[k * n + i] = b.y + b.vy * k * DT; }
    }
    let fx = 0, fy = 0;
    // 두 단계 입력(a를 0.25초, 이후 b)을 따라갔을 때 최소 여유 거리(탄 표면~플레이어 표면). 스텝 사이는 선분으로 보간해 고속탄 통과를 막음
    const clearOf = (a, b) => {
      let qx = p.x, qy = p.y, min = 1e9;
      for (let k = 0; k < N; k++) {
        const dir = k < K1 ? a : b, il = Math.hypot(dir[0], dir[1]) || 1;
        const nx = clamp(qx + dir[0] / il * C.MOVE * DT, ab[0] + R, ab[1] - R), ny = clamp(qy + dir[1] / il * C.MOVE * DT, C.TOP + R, C.BOT - R);
        for (let i = 0; i < n; i++) {
          const r0x = bx[k * n + i] - qx, r0y = by[k * n + i] - qy, dx = bx[(k + 1) * n + i] - nx - r0x, dy = by[(k + 1) * n + i] - ny - r0y, dd = dx * dx + dy * dy;
          const tt = dd > 0 ? clamp(-(r0x * dx + r0y * dy) / dd, 0, 1) : 0, c = Math.hypot(r0x + dx * tt, r0y + dy * tt) - rr[i];
          if (c < min) min = c;
        }
        const t = s.el + (k + 1) * DT;
        for (const f of ls) if (t >= f.hot && t < f.until) {
          const ex = Math.max(f.x - nx, 0, nx - f.x - f.w), ey = Math.max(f.y - ny, 0, ny - f.y - f.h);
          const c = (ex === 0 && ey === 0 ? -Math.min(nx - f.x, f.x + f.w - nx, ny - f.y, f.y + f.h - ny) : Math.hypot(ex, ey)) - R;
          if (c < min) min = c;
        }
        qx = nx; qy = ny;
      }
      fx = qx; fy = qy;
      return min;
    };
    mv.danger = (n || ls.length) ? clearOf(DIRS[0], DIRS[0]) + R : 1e9;
    let best = -1e9, bd = DIRS[0];
    if (mv.danger < 1e9) for (const a of DIRS) for (const b of L.plan2 ? DIRS : [a]) {
      const c = clearOf(a, b), sc = Math.min(c - L.margin, 80) - 0.02 * Math.hypot(fx - (ab[0] + ab[1]) / 2, fy - (C.TOP + C.BOT) / 2);
      if (sc > best) { best = sc; bd = a; }
    }
    mv.dx = bd[0]; mv.dy = bd[1];
    let wx = 0, wy = 0;
    if (!wd.idle) { wx = Math.abs(wd.tx - p.x) > 8 ? Math.sign(wd.tx - p.x) : 0; wy = Math.abs(wd.ty - p.y) > 8 ? Math.sign(wd.ty - p.y) : 0; }
    if (mv.danger > 70 && (mv.danger === 1e9 || clearOf([wx, wy], [wx, wy]) + R > 50)) { mv.dx = wx; mv.dy = wy; } // 안전할 때만 배회 적용
    return mv;
  }

  function aiInput(s, p, ai) {
    const o = foe(s, p), L = ai.lv || (ai.lv = LEVELS.hard), inp = newInp(), mv = aiMove(s, p, o, ai), danger = mv.danger;
    inp.dx = mv.dx; inp.dy = mv.dy;
    if (ai.next > s.el + 1) { ai.next = 0; ai.pick = -1; }
    if (s.el < ai.next) return inp;
    if (ai.pick >= 0) { inp.sel = ai.pick; ai.pick = -1; ai.next = s.el + rnd(...L.think); return inp; } // 두 번째 입력: 같은 슬롯 키 한 번 더 = 발동
    ai.next = s.el + rnd(...L.think);
    if (p.deck.length === 0 && p.grave.length > 0 && p.mana >= redrawCost(p) && (p.pend > 0 || p.hand.length <= 2)) { inp.redraw = true; return inp; }
    const sm = L.smart, kindOf = id => Cards[id].kind;
    const near = s.pool.filter(x => x.active && x.owner === o.team && Math.abs(x.x - p.x) < 300).length;
    const atk = p.hand.some(h => kindOf(h) === 'atk' && Cards[h].cost >= 3);
    const buffed = p.boost || p.copy;
    const usable = id => {
      const c = Cards[id];
      if (c.cost > p.mana || (c.kind === 'trap' && p.traps.length >= C.TRAPS)) return false;
      switch (id) {
        case 'S01': return p.mana <= 5;
        case 'S02': return danger < (sm > 1 ? 50 : 40);
        case 'S12': return (danger < 40 || (sm > 1 && p.lives <= 2 && danger < 60)) && p.inv < 1;
        case 'S13': return p.ref < 1 && p.mana <= 8;
        case 'S09': return near > 40;
        case 'S04': return p.hand.length <= 3;
        case 'S03': case 'S11': return atk && !(id === 'S03' ? p.boost : p.copy);
        case 'S08': return false;
        case 'S06': return sm === 0 || o.mana >= 4;
        case 'S05': return sm === 0 || near > 12;
        case 'S07': case 'S10': return sm === 0 || (p.hand.some(h => kindOf(h) === 'atk' && Cards[h].cost <= p.mana - c.cost));
        default: return true;
      }
    };
    const reserve = sm > 1 && p.hand.includes('S02') ? 3 : 0; // 지옥: 대시용 마나를 남겨 둠
    const weight = id => {
      const c = Cards[id]; let w = c.cost + 1;
      if (sm > 0) {
        if (buffed && c.kind === 'atk') w *= 3;                  // 강화/복사 켜져 있으면 공격 우선
        if (p.mana >= 8) w = (c.cost + 1) ** 2;                   // 마나가 넘치면 비싼 카드로 소모
        if (c.kind === 'trap' && p.traps.length < 2) w *= 1.5;   // 함정은 미리 깔아 둠
      }
      return w;
    };
    const cand = p.hand.map((id, i) => ({ i, id, w: weight(id), ok: usable(id) && !(reserve && p.mana - Cards[id].cost < reserve && id !== 'S02' && id !== 'S12') })).filter(x => x.ok);
    let r0 = rand() * cand.reduce((a, x) => a + x.w, 0);
    for (const x of cand) if ((r0 -= x.w) <= 0) { inp.sel = x.i; if (p.sel !== x.i) { ai.pick = x.i; ai.next = s.el + 0.15; } break; }
    return inp;
  }

  const Sim = { C, init, parseCards, makeState, step, playCard, playFree, redraw, redrawCost, islandX, mult, newInp, newAi, aiInput, aiDeck, dirOf, LEVELS };
  if (typeof module !== 'undefined') module.exports = Sim; else root.Sim = Sim;
})(typeof window !== 'undefined' ? window : globalThis);
