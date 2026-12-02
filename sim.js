// 순수 게임 로직(웹판). Unity/Assets/Scripts/Sim.cs의 JS 포팅 — 규칙을 바꾸면 양쪽을 함께 고친다. 좌표는 픽셀(x 0..1280, y 105..525 섬).
// 브라우저: <script src="sim.js"> → 전역 Sim. Node: require('./sim.js').
(function (root) {
  const C = { W: 1280, H: 720, TOP: 105, BOT: 525, ISLAND_W: 440, TIME: 180, INV: 2, PLAYER_R: 14, BULLET_R: 6, BIG_R: 18, MOVE: 260, DASH: 120, DASH_T: 0.3, INV_CARD: 4, REF_T: 70, REF_EVERY: 5,
    LIVES: 3, MAX_BULLETS: 1000, MANA0: 3, MANA_MAX: 9, HAND: 7, START: 5, TRAPS: 3, RC: [2, 4, 6, 8, 9] };
  const Span = C.BOT - C.TOP, GAP = 70, PI = Math.PI;
  const dirOf = p => p.dirV || (p.id === 'p1' ? 1 : -1);
  const rnd = (a, b) => a + Math.random() * (b - a);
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
  const foe = (s, p) => p.id === 'p1' ? s.p2 : s.p1;
  const mult = el => 1 + 0.2 * Math.min(4, Math.max(0, Math.floor((el - 120) / 15)));
  function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } }
  const later = (s, d, f) => s.q.push({ at: s.el + d, f, cur: s.cur });

  function makeState(decks) { // decks = { p1: [id..], p2: [id..] } (없으면 전 카드)
    const s = { t: C.TIME, el: 0, q: [], pool: [], free: [], active: 0, spawned: 0, ser: 0, cur: 0, over: false, result: null,
      zones: [], fxs: [], notes: [], pops: [], vfxs: [], smokes: [], ev: [], half: new Map(), cuts: new Map() };
    for (let i = 0; i < C.MAX_BULLETS; i++) s.pool.push({ i, active: false, x: 0, y: 0, vx: 0, vy: 0, ax: 0, ay: 0, ttl: Infinity, home: 0, r: C.BULLET_R, age: 0, cutD: 0, cutX: 0, t0: 0, sl: 0, sm: 0, owner: '', upd: null });
    for (let i = C.MAX_BULLETS - 1; i >= 0; i--) s.free.push(i);
    const mk = id => {
      const a = islandX(id);
      const p = { id, x: (a[0] + a[1]) / 2, y: (C.TOP + C.BOT) / 2, dirV: 0, lives: C.LIVES, pend: 0, rc: 0, sel: 0, inv: 0, mana: C.MANA0, freeze: 0, fail: 0, boost: false, copy: false, ref: 0, refAcc: 0,
        deck: (decks && decks[id] || Deck).slice(), hand: [], grave: [], gone: [], traps: [], dash: { t: 0, vx: 0, vy: 0 } };
      shuffle(p.deck);
      for (let i = 0; i < C.START; i++) draw1(p);
      return p;
    };
    s.p1 = mk('p1'); s.p2 = mk('p2');
    return s;
  }

  // 탄은 풀에서 재사용. 풀이 비면(상한 1000) null. o = { r, home, ttl, upd }
  function add(s, x, y, vx, vy, owner, o = {}) {
    if (s.half.has(s.cur)) { const h = s.half.get(s.cur); s.half.set(s.cur, h + 1); if (h % 2 === 1) return null; } // T06: 절반 제거
    if (!s.free.length) return null;
    const b = s.pool[s.free.pop()], cut = s.cuts.get(s.cur);
    Object.assign(b, { active: true, x, y, vx, vy, ax: 0, ay: 0, ttl: o.ttl ?? Infinity, home: o.home || 0, owner, r: o.r ?? C.BULLET_R, upd: o.upd || null,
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
    const o = foe(s, p), ts = springTraps(s, o, 'R');
    p.mana -= redrawCost(p); p.rc++; s.ev.push('redraw');
    p.deck = p.grave.slice(); shuffle(p.deck); p.grave = [];
    while (p.pend > 0 && p.deck.length > 0 && p.hand.length < C.HAND) { p.hand.push(p.deck.pop()); p.pend--; }
    if (p.hand.length >= C.HAND) p.pend = 0;
    for (const t of ts) trap(t, s, o, p);
    return true;
  }

  // ── 이펙트(표시 전용): 파티클 + 확산 링. 최대 400개 ──
  function burst(s, x, y, owner, n, v, life, dir = 0, spread = 2 * PI) {
    for (let i = 0; i < n && s.vfxs.length < 400; i++) {
      const a = dir + (Math.random() - 0.5) * spread, w = v * (0.4 + Math.random() * 0.6);
      s.vfxs.push({ x, y, vx: Math.cos(a) * w, vy: Math.sin(a) * w, age: 0, life: life * (0.6 + Math.random() * 0.8), ring: 0, owner, col: Math.floor(Math.random() * 3) });
    }
  }
  const ring = (s, x, y, owner, r) => s.vfxs.push({ x, y, vx: 0, vy: 0, age: 0, life: 0.35, ring: r, owner, col: 2 });
  function muzzle(s, id, p) {
    const d = dirOf(p), big = Cards[id].cost >= 5 ? 2 : 1, f = foe(s, p);
    if (id === 'A13' || id === 'A19' || id === 'A10') return;
    if (id === 'A11') { burst(s, C.W / 2, (C.TOP + C.BOT) / 2, p.id, 24, 300, 0.5); ring(s, C.W / 2, (C.TOP + C.BOT) / 2, p.id, 60); }
    else if (id === 'A14') { ring(s, f.x, f.y, p.id, 220); burst(s, f.x, f.y, p.id, 16, 160, 0.5); }
    else { burst(s, p.x + d * 20, p.y, p.id, 8 * big, 240, 0.3, d > 0 ? 0 : PI, 1.4); ring(s, p.x + d * 20, p.y, p.id, 28 * big); }
  }

  // ── 카드 효과 ──
  function col(s, p, n, x, vx, r = C.BULLET_R) {
    const sp = 60 + 2 * r; n = Math.min(n, Math.floor(390 / sp) + 1);
    const h = sp * (n - 1), y0 = Math.min(C.BOT - h / 2, Math.max(C.TOP + h / 2, p.y)) - h / 2;
    for (let i = 0; i < n; i++) add(s, x, y0 + i * sp, vx, 0, p.id, { r });
  }
  function wobble(s, p, both) {
    const d = dirOf(p), n = 5;
    for (let k = 0; k < n; k++) {
      const y0 = C.TOP + 60 + (k + 0.5) * (Span - 120) / n, A = rnd(25, 55), w = rnd(2, 4), ph = rnd(0, 7), A2 = rnd(10, 30), w2 = rnd(5, 8), ph2 = rnd(0, 7), wx = rnd(2, 4), phx = rnd(0, 7);
      add(s, p.x + d * 30, y0, d * 200, 0, p.id, { r: C.BIG_R, upd: b => {
        b.y = y0 + A * Math.sin(w * b.age + ph) + A2 * Math.sin(w2 * b.age + ph2);
        if (both) b.vx = d * (200 + 120 * Math.sin(wx * b.age + phx));
        return true;
      } });
    }
  }
  function fire(s, id, who, m, inp, twice) {
    effect(id, s, who, m, inp); muzzle(s, id, who);
    if (!twice) return;
    let v = 0; for (const b of s.pool) if (b.active && b.age === 0 && b.owner === who.id) v = Math.max(v, Math.hypot(b.vx, b.vy));
    const snap = { id: who.id, dirV: dirOf(who), x: who.x, y: who.y };
    later(s, v > 0 ? 60 / v : 0.3, () => { effect(id, s, snap, m, inp); muzzle(s, id, snap); });
  }

  function effect(id, s, p, m, inp) {
    const d = dirOf(p), pl = p, f = foe(s, p);
    switch (id) {
      case 'A01': col(s, p, cnt(15, m), p.x + d * 20, d * 300); break;
      case 'A02': for (let k = 0; k < 2; k++) col(s, p, cnt(15, m), p.x + d * (20 + k * 45), d * 300); break;
      case 'A03': col(s, p, cnt(10, m), p.x + d * 20, d * 420, C.BIG_R); break;
      case 'A04': { const n = Math.min(cnt(10, m), 10);
        for (let i = 0; i < n; i++) { const a = (i / (n - 1) - 0.5) * PI / 2; add(s, p.x, p.y, Math.cos(a) * d * 240, Math.sin(a) * 240, p.id); } break; }
      case 'A05': { const n = cnt(20, m), g = C.TOP + Math.random() * (Span - GAP), ox = p.x + d * 30;
        for (let i = 0; i < n; i++) { const y = C.TOP + (i + 0.5) * Span / n;
          if (y < g || y >= g + GAP) later(s, i * 1.2 / n, () => add(s, ox, y, d * 160, 0, p.id)); } break; }
      case 'A06': { const n = cnt(20, m), ox = p.x + d * 30; let g1 = rnd(C.TOP, C.BOT - 4 * GAP), g2 = rnd(g1 + 3 * GAP, C.BOT - GAP); if (Math.random() < 0.5) [g1, g2] = [g2, g1]; // 간격 >= 3*GAP 보장(재추첨 루프는 가운데 값에서 무한 반복)
        const shift = y => g2 > g1 ? (y >= g1 + GAP && y < g2 + GAP ? -GAP : 0) : (y >= g2 && y < g1 ? GAP : 0);
        for (let i = n - 1; i >= 0; i--) {
          const y = C.TOP + (i + 0.5) * Span / n; if (y >= g1 && y < g1 + GAP) continue;
          const sh = shift(y);
          later(s, (n - 1 - i) * 1.2 / n, () => add(s, ox, y, d * 160, 0, p.id, { upd: b => {
            if (sh !== 0 && b.sl === 0 && (b.x - C.W / 2) * d >= 0) { b.sl = 1; b.t0 = b.age; b.vy = sh / 0.3; }
            else if (b.sl === 1 && b.age - b.t0 >= 0.3) { b.sl = 2; b.vy = 0; }
            return true;
          } }));
        } break; }
      case 'A07': { const n = cnt(1, m); for (let i = 0; i < n; i++) add(s, p.x, p.y + (i - (n - 1) / 2) * 30, d * 200, 0, p.id, { home: 200, ttl: 6 }); break; }
      case 'A08': for (let i = 0; i < cnt(15, m); i++) { const a = (Math.random() - 0.5) * 0.9, v = 180 + Math.random() * 100; add(s, p.x, p.y, Math.cos(a) * d * v, Math.sin(a) * v, p.id); } break;
      case 'A09': add(s, p.x + d * 20, p.y, d * 220, 0, p.id, { upd: b => {
        if ((b.x - C.W / 2) * d < 0) return true;
        burst(s, b.x, b.y, b.owner, 14, 220, 0.4); ring(s, b.x, b.y, b.owner, 40);
        const n = cnt(16, m); for (let i = 0; i < n; i++) { const a = (d > 0 ? 0 : PI) + ((i + 0.5) / n - 0.5) * PI; add(s, b.x, b.y, Math.cos(a) * 200, Math.sin(a) * 200, b.owner); }
        return false;
      } }); break;
      case 'A10': { const n = cnt(15, m), ab = islandX(f.id); for (let i = 0; i < n; i++) later(s, i / n, () => add(s, rnd(ab[0] + 10, ab[1] - 10), C.TOP, 0, 240, p.id)); break; }
      case 'A11': { const n = cnt(75, m), fwd = d > 0 ? 0 : PI, ox = C.W / 2, oy = (C.TOP + C.BOT) / 2;
        for (let i = 0; i < n; i++) later(s, i * 3 / n, () => { const a = fwd + i * 6 * PI / n; add(s, ox, oy, Math.cos(a) * 220, Math.sin(a) * 220, p.id); }); break; }
      case 'A12': { const rows = 7, cols = Math.ceil(cnt(40, m) / rows), ox = p.x + d * 30;
        const prof = t => t < 1.5 ? 90 : t < 2.3 ? 0 : Math.min(280, 90 + (t - 2.3) * 180);
        for (let c = 0; c < cols; c++) later(s, c * 0.5, () => { for (let r = 0; r < rows; r++)
          add(s, ox, C.TOP + (r + 0.5) * Span / rows, d * 90, 0, p.id, { upd: b => { b.vx = d * prof(b.age); return true; } }); }); break; }
      case 'A13': { const n = cnt(6, m), st = 34; s.fxs.push({ x: p.id === 'p1' ? C.ISLAND_W : 0, y: f.y - (n - 1) / 2 * st - 12, w: C.W - C.ISLAND_W, h: (n - 1) * st + 24, hot: s.el + 1, until: s.el + 2, owner: p.id, lit: false }); break; }
      case 'A14': { const n = Math.min(cnt(12, m), 15);
        for (let i = 0; i < n; i++) { const a = i / n * 2 * PI, c = Math.cos(a), sn = Math.sin(a); const b = add(s, f.x + c * 220, f.y + sn * 220, -c * 80, -sn * 80, p.id); if (b) { b.cutD = -d; b.cutX = C.W / 2; } } break; }
      case 'A15': { const n = cnt(60, m);
        for (let i = 0; i < n; i++) later(s, i * 3 / n, () => { const a = (Math.random() - 0.5) * 0.8, v = rnd(220, 320); add(s, p.x, p.y, Math.cos(a) * d * v, Math.sin(a) * v, p.id); }); break; }
      case 'A16': { const n = cnt(22, m), gap = 0.2 * Span, sp = (Span - gap) / n, ox = p.x + d * 30; let g0 = null;
        for (const t of [0, 1, 2]) { let g; do g = C.TOP + rnd(0, Span - gap); while (g0 !== null && Math.abs(g - g0) < 160); g0 = g;
          for (let i = 0; i < n; i++) { let y = C.TOP + (i + 0.5) * sp; if (y >= g) y += gap; later(s, t, () => add(s, ox, y, d * 200, 0, p.id)); } } break; }
      case 'A19': for (let i = 0; i < 4; i++) later(s, i, () => { for (const dd of i === 0 ? [0] : [-1, 1])
        s.fxs.push({ x: p.id === 'p1' ? C.ISLAND_W : 0, y: (C.TOP + C.BOT) / 2 + dd * i * 60 - 7, w: C.W - C.ISLAND_W, h: 14, hot: s.el + 1, until: s.el + 2, owner: p.id, lit: false }); }); break;
      case 'A17': wobble(s, p, false); break;
      case 'A18': wobble(s, p, true); break;
      case 'S01': pl.mana = Math.min(C.MANA_MAX, pl.mana + 3); break;
      case 'S02': { const L = Math.hypot(inp.dx, inp.dy), k = C.DASH / C.DASH_T;
        pl.dash = L > 0 ? { t: C.DASH_T, vx: inp.dx / L * k, vy: inp.dy / L * k } : { t: C.DASH_T, vx: d * k, vy: 0 };
        pl.inv = Math.max(pl.inv, C.DASH_T); break; }
      case 'S03': pl.boost = true; break;
      case 'S04': draw1(pl); draw1(pl); break;
      case 'S05': s.zones.push({ id: p.id, f: 0.5, until: s.el + 5 }); break;
      case 'S06': f.mana = Math.max(0, f.mana - 2); break;
      case 'S07': s.zones.push({ id: f.id, f: 2, until: s.el + 5 }); break;
      case 'S08': { const n = pl.hand.length; pl.grave.push(...pl.hand); pl.hand = []; for (let i = 0; i < n - 1; i++) draw1(pl); break; }
      case 'S09': { const ab = islandX(p.id); for (const x of s.pool) if (x.active && x.owner !== p.id && x.x >= ab[0] && x.x <= ab[1]) release(s, x); break; }
      case 'S10': f.freeze = Math.max(f.freeze, 1.5); break;
      case 'S11': pl.copy = true; break;
      case 'S13': pl.ref = C.REF_T; break;
      case 'S12': pl.inv = Math.max(pl.inv, C.INV_CARD); break;
    }
  }

  function trap(id, s, o, a) {
    switch (id) {
      case 'T01': a.mana = Math.max(0, a.mana - 3); break;
      case 'T02': { const d = a.id === 'p1' ? -1 : 1;
        for (let i = 0; i < 5; i++) add(s, C.W / 2, a.y + (i - 2) * 30, d * 260, 0, o.id); break; }
      case 'T03': a.freeze = Math.max(a.freeze, 1); break;
      case 'T04': if (a.hand.length > 0) { const i = Math.floor(Math.random() * a.hand.length); a.grave.push(a.hand[i]); a.hand.splice(i, 1); } break;
      case 'T07': for (let i = 0; i < 12; i++) { const t = i / 12 * 2 * PI; add(s, o.x, o.y, Math.cos(t) * 220, Math.sin(t) * 220, o.id); } break;
      case 'T08': a.inv /= 2; break;
    }
  }

  // 조건에 맞는 함정을 무덤(소멸이면 소멸 더미)으로 보내고 알림. 발동한 함정 id 반환
  function springTraps(s, o, id) {
    const ts = o.traps.filter(t => Cards[t].on(id, K(id)));
    for (const t of ts) {
      o.traps.splice(o.traps.indexOf(t), 1); (Cards[t].exhaust ? o.gone : o.grave).push(t);
      s.notes.push({ txt: `${o.id.toUpperCase()} 함정: ${Cards[t].name} — ${Cards[t].fx}`, victim: foe(s, o).id, until: s.el + 3 });
    }
    return ts;
  }
  function hit(s, t) {
    if (t.inv > 0) return;
    t.lives--; t.inv = C.INV; s.ev.push('hit'); s.pops.push({ x: t.x, y: t.y, until: s.el + 1 });
    burst(s, t.x, t.y, foe(s, t).id, 22, 320, 0.5); ring(s, t.x, t.y, foe(s, t).id, 50);
    for (const x of springTraps(s, t, 'HIT')) trap(x, s, t, foe(s, t));
  }

  const playCard = (s, p, i, inp) => i >= 0 && i < p.hand.length && playCore(s, p, p.hand[i], i, inp, false);
  const playFree = (s, p, id, inp) => playCore(s, p, id, -1, inp, true);
  function playCore(s, p, id, i, inp, free) {
    const c = Cards[id];
    if (c.kind === 'trap' && p.traps.length >= C.TRAPS) {
      const full = '함정 칸이 가득 찼습니다';
      s.notes = s.notes.filter(n => !(n.victim === p.id && n.txt === full)); // 연타해도 한 줄만
      s.notes.push({ txt: full, victim: p.id, until: s.el + 1.5 });
      return false;
    }
    if (!free && p.mana < c.cost) return false;
    if (!free) { p.mana -= c.cost; p.hand.splice(i, 1); }
    if (c.kind === 'trap') p.traps.push(id);
    else if (!free) (c.exhaust ? p.gone : p.grave).push(id);
    const o = foe(s, p), ts = springTraps(s, o, id);
    s.cur = ++s.ser;
    if (ts.includes('T06')) s.half.set(s.cur, 0);
    if (!ts.includes('T05')) {
      const m = mult(s.el), bullet = c.kind === 'atk' && !c.zone, twice = bullet && p.boost;
      if (twice) p.boost = false;
      if (c.kind !== 'trap') fire(s, id, p, m, inp, twice); else muzzle(s, id, p);
      if (bullet && p.copy && id !== 'A14') { // A14는 상대 둘레 링이라 뒤쪽 복사 불가(복사본이 중앙선 컷에 전부 지워졌음) → 버프 유지
        p.copy = false;
        const d = -dirOf(p), orig = s.cur; s.cur = ++s.ser;
        s.cuts.set(s.cur, { x: C.W / 2, d });
        if (s.half.has(orig)) s.half.set(s.cur, 0);
        fire(s, id, { id: p.id, dirV: d, x: o.id === 'p1' ? 20 : C.W - 20, y: p.y }, m, inp, twice);
      }
    }
    s.cur = 0;
    for (const t of ts) trap(t, s, o, p);
    s.ev.push(c.kind);
    if (!free) draw1(p, i);
    return true;
  }

  const newInp = () => ({ dx: 0, dy: 0, sel: -1, redraw: false });

  function step(s, dt, inp1, inp2) {
    if (s.over) return;
    const rate = s.el < 60 ? 0.5 : 1;
    s.t = Math.max(0, s.t - dt); s.el += dt;
    const live = a => a.filter(z => z.until > s.el);
    s.zones = live(s.zones); s.fxs = live(s.fxs); s.notes = live(s.notes); s.pops = live(s.pops);
    for (let qi = 0; qi < s.q.length; qi++) { const e = s.q[qi]; if (e.at <= s.el) { s.cur = e.cur; e.f(); } }
    s.cur = 0;
    s.q = s.q.filter(e => e.at > s.el);
    for (const [p, inp] of [[s.p1, inp1], [s.p2, inp2]]) {
      const ab = islandX(p.id), r = C.PLAYER_R, d = p.dash, il = Math.max(1, Math.hypot(inp.dx, inp.dy)); // 대각선도 같은 속도
      let vx = inp.dx / il * C.MOVE, vy = inp.dy / il * C.MOVE, mdt = dt;
      if (d.t > 0) { mdt = Math.min(dt, d.t); vx = d.vx; vy = d.vy; d.t -= mdt; } // 남은 시간만큼만 이동
      if (p.freeze > 0) { vx = vy = 0; d.t = 0; p.freeze = Math.max(0, p.freeze - dt); }
      p.x = Math.min(ab[1] - r, Math.max(ab[0] + r, p.x + vx * mdt));
      p.y = Math.min(C.BOT - r, Math.max(C.TOP + r, p.y + vy * mdt));
      p.inv = Math.max(0, p.inv - dt);
      p.mana = Math.min(C.MANA_MAX, p.mana + rate * dt);
      if (p.ref > 0) { const u = Math.min(dt, p.ref); p.ref -= u; p.refAcc += u; for (; p.refAcc >= C.REF_EVERY; p.refAcc -= C.REF_EVERY) p.mana = Math.min(C.MANA_MAX, p.mana + 1); if (p.ref <= 0) p.refAcc = 0; }
      const again = inp.sel >= 0 && inp.sel === p.sel;
      if (inp.sel >= 0) p.sel = inp.sel;
      p.fail = Math.max(0, p.fail - dt);
      if (again && !playCard(s, p, Math.min(p.sel, p.hand.length - 1), inp)) { p.fail = 0.4; s.ev.push('fail'); }
      if (inp.redraw) redraw(s, p);
    }
    for (const b of s.pool) {
      if (!b.active) continue;
      const tgt = b.owner === 'p1' ? s.p2 : s.p1;
      b.age += dt;
      if (b.upd && !b.upd(b)) { release(s, b); continue; }
      if (b.home > 0) {
        const dx = tgt.x - b.x, dy = tgt.y - b.y; let L = Math.hypot(dx, dy); if (L === 0) L = 1; const k = Math.min(1, 3 * dt);
        b.vx += (dx / L * b.home - b.vx) * k; b.vy += (dy / L * b.home - b.vy) * k;
      }
      b.vx += b.ax * dt; b.vy += b.ay * dt;
      let f = 1;
      for (const z of s.zones) { const za = islandX(z.id); if (b.x >= za[0] && b.x <= za[1]) f *= z.f; }
      b.x += b.vx * dt * f; b.y += b.vy * dt * f;
      if ((b.sm -= dt) <= 0 && s.smokes.length < 600) { b.sm = 0.06; s.smokes.push({ x: b.x - b.vx * 0.02, y: b.y - b.vy * 0.02, r: b.r * 0.8, age: 0, life: 0.54 + Math.random() * 0.24, owner: b.owner }); } // 연기 꼬리(표시 전용)
      const outside = (b.x < -20 && b.vx <= 0) || (b.x > C.W + 20 && b.vx >= 0) || (b.y < C.TOP - 20 && b.vy <= 0) || (b.y > C.BOT + 20 && b.vy >= 0);
      if ((b.ttl -= dt) <= 0 || outside || (b.cutD !== 0 && (b.x - b.cutX) * b.cutD >= 0)) { release(s, b); continue; }
      const ex = b.x - tgt.x, ey = b.y - tgt.y, rr = C.PLAYER_R + b.r;
      if (ex * ex + ey * ey > rr * rr) continue;
      hit(s, tgt);
      release(s, b);
    }
    for (const q of s.smokes) q.age += dt;
    s.smokes = s.smokes.filter(q => q.age < q.life);
    for (const q of s.vfxs) { q.age += dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= 1 - 3 * dt; q.vy *= 1 - 3 * dt; }
    s.vfxs = s.vfxs.filter(q => q.age < q.life);
    for (const f of s.fxs) {
      if (!f.owner || s.el < f.hot) continue;
      if (!f.lit) { f.lit = true; burst(s, f.owner === 'p1' ? f.x : f.x + f.w, f.y + f.h / 2, f.owner, 18, 420, 0.4, f.owner === 'p1' ? 0 : PI, 1.2); }
      burst(s, rnd(f.x, f.x + f.w), f.y + Math.random() * f.h, f.owner, 2, 120, 0.3, -PI / 2, 3); // 빔을 따라 튀는 불꽃
      const t = f.owner === 'p1' ? s.p2 : s.p1, r = C.PLAYER_R;
      if (t.x + r >= f.x && t.x - r <= f.x + f.w && t.y + r >= f.y && t.y - r <= f.y + f.h) hit(s, t);
    }
    if (s.p1.lives <= 0 || s.p2.lives <= 0 || s.t === 0) {
      s.over = true; s.ev.push('over');
      s.result = s.p1.lives === s.p2.lives ? 'draw' : s.p1.lives > s.p2.lives ? 'p1' : 'p2';
    }
  }

  // ── AI: 이동=매 프레임 탄 회피(등속 직선 예측), 카드=0.4~0.9초마다 판단 ──
  const newAi = () => ({ next: 0, pick: -1 });
  function aiInput(s, p, ai) {
    const o = foe(s, p), ab = islandX(p.id), r = C.PLAYER_R, inp = newInp();
    const bs = s.pool.filter(x => x.active && x.owner === o.id && Math.abs(x.x - p.x) < 300);
    let best = -1e9, danger = 1e9;
    const mins = {};
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const L = Math.hypot(dx, dy) || 1; let min = 1e9, qx = 0, qy = 0;
      for (let k = 1; k <= 6; k++) {
        const t = k * 0.1;
        qx = clamp(p.x + dx / L * C.MOVE * t, ab[0] + r, ab[1] - r); qy = clamp(p.y + dy / L * C.MOVE * t, C.TOP + r, C.BOT - r);
        for (const x of bs) min = Math.min(min, Math.hypot(x.x + x.vx * t - qx, x.y + x.vy * t - qy) - x.r);
      }
      mins[dx + ',' + dy] = min;
      if (dx === 0 && dy === 0) danger = min;
      const sc = Math.min(min, 80) - 0.02 * Math.hypot(qx - (ab[0] + ab[1]) / 2, qy - (C.TOP + C.BOT) / 2);
      if (sc > best) { best = sc; inp.dx = dx; inp.dy = dy; }
    }
    // 배회: 위협이 없으면 상대 x에서 먼 쪽(자기 섬 바깥쪽)을 오가며 이동 + 무작위 멈춤. 위협이 있으면 위 회피 입력이 우선(멈춤 중에도 회피)
    const wd = ai.w || (ai.w = { until: 0, tx: p.x, ty: p.y, idle: false });
    if (s.el + 5 < wd.until) wd.until = 0; // 재시작 대비
    if (s.el >= wd.until) {
      if (!wd.idle && Math.random() < 0.35) { wd.idle = true; wd.until = s.el + rnd(0.3, 1.1); } // 이동 중 가끔 멈춤
      else {
        wd.idle = false; wd.until = s.el + rnd(0.5, 1.6);
        const away = p.x >= o.x ? 1 : -1, far = away > 0 ? ab[1] - r : ab[0] + r, span = ab[1] - ab[0] - 2 * r;
        wd.tx = far - away * rnd(0, 0.6) * span; // 상대와 먼 쪽 60% 구간에서 목표 선택
        wd.ty = rnd(C.TOP + r, C.BOT - r);
      }
    }
    let wx = 0, wy = 0;
    if (!wd.idle) { wx = Math.abs(wd.tx - p.x) > 8 ? Math.sign(wd.tx - p.x) : 0; wy = Math.abs(wd.ty - p.y) > 8 ? Math.sign(wd.ty - p.y) : 0; }
    const wm = mins[wx + ',' + wy];
    if (danger > 70 && wm > 50) { inp.dx = wx; inp.dy = wy; } // 안전할 때만 배회 적용
    if (ai.next > s.el + 1) { ai.next = 0; ai.pick = -1; }
    if (s.el < ai.next) return inp;
    if (ai.pick >= 0) { inp.sel = ai.pick; ai.pick = -1; ai.next = s.el + rnd(0.4, 0.9); return inp; } // 두 번째 입력: 같은 슬롯 키 한 번 더 = 발동
    ai.next = s.el + rnd(0.4, 0.9);
    if (p.deck.length === 0 && p.grave.length > 0 && p.mana >= redrawCost(p) && (p.pend > 0 || p.hand.length <= 2)) { inp.redraw = true; return inp; }
    const atk = p.hand.some(h => Cards[h].kind === 'atk' && Cards[h].cost >= 3);
    const usable = id => {
      const c = Cards[id];
      if (c.cost > p.mana || (c.kind === 'trap' && p.traps.length >= C.TRAPS)) return false;
      switch (id) {
        case 'S01': return p.mana <= 5;
        case 'S02': return danger < 40;
        case 'S12': return danger < 40 && p.inv < 1;
        case 'S13': return p.ref < 1 && p.mana <= 8;
        case 'S09': return bs.length > 40;
        case 'S04': return p.hand.length <= 3;
        case 'S03': case 'S11': return atk;
        case 'S08': return false;
        default: return true;
      }
    };
    const cand = p.hand.map((id, i) => ({ i, w: Cards[id].cost + 1, ok: usable(id) })).filter(x => x.ok);
    let r0 = Math.random() * cand.reduce((a, x) => a + x.w, 0);
    for (const x of cand) if ((r0 -= x.w) <= 0) { inp.sel = x.i; if (p.sel !== x.i) { ai.pick = x.i; ai.next = s.el + 0.15; } break; }
    return inp;
  }

  const Sim = { C, init, parseCards, makeState, step, playCard, playFree, redraw, redrawCost, islandX, mult, newInp, newAi, aiInput, dirOf };
  if (typeof module !== 'undefined') module.exports = Sim; else root.Sim = Sim;
})(typeof window !== 'undefined' ? window : globalThis);
