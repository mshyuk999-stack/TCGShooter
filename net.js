// 온라인 대전 네트워크(웹판). 브라우저: <script src="net.js"> → 전역 Net. Node: require('./net.js') (테스트용, Client 제외).
// 방식: 결정적 락스텝(1:1 직접 연결 Client / 2:2 팀전은 방장 중계 TeamClient). 매칭만 PeerJS 공개 중계가 하고(이후 PC끼리 직접 통신) 게임은 두 PC가 같은 시드/같은 입력으로 각자 시뮬레이션한다(sim.js의 opts.seed).
//  - 고정 60Hz 틱. 틱 t의 입력(양쪽)이 모두 모여야 t를 실행. 내 입력은 (현재 틱 + delay)번 틱 것으로 미리 보낸다(입력 지연 = 지연 흡수 버퍼).
//  - 가끔 상태 해시를 교환해 동기 어긋남(desync)을 감지한다.
(function (root) {
  const STEP = 1 / 60, PRE = 5, HASH_EVERY = 120;
  const NEUTRAL = () => [0, 0, -1, 0]; // [dx, dy, sel, redraw]

  // cfg: { n(인원, 기본 2), me(내 슬롯 0..n-1), send(msg), sample()→[dx,dy,sel,redraw], step(inps[슬롯 순서]), hash()→int, delay?, onDesync(tick), onTimeout() }
  // 슬롯 순서 = Sim.step의 s.players 순서(1:1은 [p1,p2], 2:2는 [p1,p2,p3,p4]). 메시지엔 보낸 슬롯 s를 실어 중계(2:2는 방장이 중계)해도 구분된다.
  class Lockstep {
    constructor(cfg) {
      this.cfg = cfg; this.n = cfg.n || 2; this.me = cfg.me || 0; this.delay = cfg.delay || PRE;
      this.tick = 0; this.acc = 0; this.sent = PRE; this.done = false; this.waitT = 0; this.waiting = false;
      this.inp = Array.from({ length: this.n }, () => new Map()); this.hMine = new Map(); this.hOther = new Map(); this.out = [];
      for (let t = 0; t < PRE; t++) for (const q of this.inp) q.set(t, NEUTRAL()); // 초기 PRE틱은 모두 무입력으로 합의
    }
    recv(m) {
      if (m.t === 'in') { const q = Number.isInteger(m.s) && m.s !== this.me ? this.inp[m.s] : null; if (q && Array.isArray(m.a)) m.a.forEach((a, i) => q.set(m.k + i, a)); }
      else if (m.t === 'h') { const mine = this.hMine.get(m.k); if (mine === undefined) { if (!this.hOther.has(m.k)) this.hOther.set(m.k, []); this.hOther.get(m.k).push(m.h); } else this.check(m.k, mine, m.h); }
    }
    check(k, a, b) { if (a !== b && !this.desync) { this.desync = true; this.cfg.onDesync && this.cfg.onDesync(k); } }
    // 실제 경과 시간 dt(초)만큼 진행. 실행한 틱 수 반환
    update(dt) {
      if (this.done) return 0;
      this.acc = Math.min(this.acc + dt, 0.5); let n = 0;
      while (this.acc >= STEP && n < 8) {
        while (this.sent <= this.tick + this.delay) { const a = this.cfg.sample(); this.inp[this.me].set(this.sent, a); this.out.push(a); this.sent++; }
        this.flush();
        const ins = this.inp.map(q => q.get(this.tick));
        if (ins.some(a => !a)) { this.waiting = true; break; }
        this.waiting = false; this.waitT = 0;
        for (const q of this.inp) q.delete(this.tick);
        this.cfg.step(ins);
        this.tick++; this.acc -= STEP; n++;
        if (this.tick % HASH_EVERY === 0) {
          const h = this.cfg.hash(), o = this.hOther.get(this.tick);
          this.cfg.send({ t: 'h', s: this.me, k: this.tick, h });
          if (o) { for (const x of o) this.check(this.tick, h, x); this.hOther.delete(this.tick); }
          this.hMine.set(this.tick, h);
        }
      }
      this.flush();
      if (this.waiting) { this.waitT += dt; if (this.waitT > 10 && this.cfg.onTimeout) { this.waitT = -1e9; this.cfg.onTimeout(); } } else this.waitT = 0;
      return n;
    }
    flush() { if (!this.out.length) return; this.cfg.send({ t: 'in', s: this.me, k: this.sent - this.out.length, a: this.out }); this.out = []; }
  }

  // 상태 해시: 게임에 영향을 주는 값만 정수로 섞는다
  function hashState(s) {
    let h = 2166136261 >>> 0; const mix = v => { h = Math.imul(h ^ (Math.round(v * 100) | 0), 16777619) >>> 0; };
    for (const p of s.players) { mix(p.x); mix(p.y); mix(p.lives); mix(p.mana); mix(p.inv); mix(p.hand.length); mix(p.deck.length); mix(p.grave.length); mix(p.traps.length); mix(p.freeze); for (const c of p.hand) for (let i = 0; i < c.length; i++) mix(c.charCodeAt(i)); }
    mix(s.active); mix(s.spawned); mix(s.ser); mix(s.el); mix(s.t);
    for (const b of s.pool) if (b.active) { mix(b.x); mix(b.y); }
    return h >>> 0;
  }
  // 매칭·연결(브라우저 전용): 우리 서버 없이 PeerJS 공개 중계(0.peerjs.com)로 상대를 찾고, 이후엔 PC끼리 WebRTC로 직접 통신한다.
  //  - 빠른 매칭: 약속된 대기 자리 ID(m1-q0, q1, …)를 차례로 선점 시도 → 비어 있으면 내가 "대기자", 이미 있으면 그 사람에게 접속(=매칭)
  //  - 방 만들기/참가: 방 코드를 ID(m1-r코드)로 등록해 두고 상대가 그 ID로 접속
  //  - 대기자가 시드·진영을 정해 match 메시지를 보낸다. 이후 deck/in/h 메시지는 그대로 상대에게 전달(Lockstep과 동일 형식)
  // 인터페이스: send({t:'quick'|'host'|'join'|'cancel'|'leave'|그 외=상대에게 전달}), 콜백 open/msg/pong/error/close, rtt
  const PREFIX = 'tcgshoot-m1-', SLOTS = 8, CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const PEER_URLS = ['https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js', 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js'];
  function loadPeer(cb, i = 0) { // PeerJS 라이브러리를 필요할 때 불러옴(실패하면 다음 주소, 모두 실패하면 cb(false))
    if (typeof Peer !== 'undefined') return cb(true);
    if (i >= PEER_URLS.length) return cb(false);
    const sc = document.createElement('script'); sc.src = PEER_URLS[i]; sc.onload = () => cb(typeof Peer !== 'undefined'); sc.onerror = () => { sc.remove(); loadPeer(cb, i + 1); };
    document.head.appendChild(sc);
  }
  class Client {
    constructor(_unused, h) {
      this.h = h; this.rtt = 0; this.peers = []; this.conn = null; this.gen = 0; this.waiting = false; this.matched = false; this.alive = true;
      loadPeer(ok => { if (!this.alive) return; if (ok) h.open && h.open(); else h.error && h.error(); });
    }
    send(o) {
      if (o.t === 'quick') this.quick(); else if (o.t === 'host') this.host(); else if (o.t === 'join') this.join(o.code);
      else if (o.t === 'cancel') this.reset(); else if (o.t === 'leave') this.reset(); else if (o.t === 'ping') return;
      else if (this.conn && this.conn.open) this.conn.send(o);
    }
    close() { this.alive = false; this.reset(); }
    reset() { // 대기·연결 모두 정리(상대는 연결이 끊긴 걸 보게 됨)
      this.gen++; this.waiting = false; this.matched = false; clearInterval(this.timer); this.conn = null;
      for (const p of this.peers) { try { p.destroy(); } catch { } } this.peers = [];
    }
    mk(id) { const p = id ? new Peer(id, { debug: 0 }) : new Peer({ debug: 0 }); this.peers.push(p); return p; }
    fatal(e) { return !!e && ['network', 'server-error', 'socket-error', 'socket-closed', 'browser-incompatible', 'ssl-unavailable', 'invalid-key'].includes(e.type); }
    netErr(gen) { if (gen !== this.gen || this.matched) return; this.reset(); this.h.msg({ t: 'err', msg: '매칭 중계 서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 보세요' }); }
    attach(conn, gen) { // 상대와 데이터 연결이 열림
      this.conn = conn; this.matched = true; this.waiting = false;
      conn.on('data', d => { if (!d || typeof d.t !== 'string') return;
        if (d.t === 'p') conn.send({ t: 'q', ts: d.ts }); else if (d.t === 'q') { this.rtt = performance.now() - d.ts; this.h.pong && this.h.pong(this); } else this.h.msg(d); });
      conn.on('close', () => { console.warn('[net] 상대 연결 close', 'matched=' + this.matched); if (this.conn === conn && gen === this.gen) { this.conn = null; this.matched = false; clearInterval(this.timer); this.h.msg({ t: 'peer_left' }); } });
      this.timer = setInterval(() => { if (conn.open) conn.send({ t: 'p', ts: performance.now() }); }, 2000);
    }
    incoming(peer, gen) { // 대기자 쪽: 첫 접속만 받아 매칭 확정
      peer.on('connection', c => {
        if (gen !== this.gen || !this.waiting || this.conn) { c.on('open', () => c.close()); return; }
        this.waiting = false;
        c.on('open', () => {
          if (this.conn !== c) this.attach(c, gen);
        });
        c.on('data', d => { // 게스트가 hello를 보내면 매칭 확정(시드·진영 결정)
          if (!d || d.t !== 'hello' || c._m) return; c._m = true;
          if (this.conn !== c) this.attach(c, gen);
          const first = Math.random() < 0.5, seed = Math.floor(Math.random() * 0x100000000);
          c.send({ t: 'match', side: first ? 'p2' : 'p1', seed }); this.h.msg({ t: 'match', side: first ? 'p1' : 'p2', seed });
        });
      });
    }
    quick() { this.reset(); this.waiting = true; this.slot(0, this.gen); }
    slot(n, gen) {
      if (gen !== this.gen) return;
      if (n >= SLOTS) { setTimeout(() => this.slot(0, gen), 1500); return; } // 자리가 모두 찼으면 잠시 뒤 처음부터 다시
      const id = PREFIX + 'q' + n, p = this.mk(id);
      p.on('open', () => { if (gen === this.gen) this.incoming(p, gen); });  // 내가 n번 자리의 대기자
      p.on('error', e => {
        if (e.type !== 'unavailable-id') { console.warn('[net] slot error', e.type); return this.fatal(e) ? this.netErr(gen) : undefined; }
        try { p.destroy(); } catch { } this.guest(id, n, gen); // 이미 대기자가 있음 → 그 사람에게 접속
      });
    }
    guest(id, n, gen) {
      if (gen !== this.gen) return;
      const g = this.mk(); let done = false;
      const next = same => { if (done) return; done = true; clearTimeout(tm); try { g.destroy(); } catch { } this.slot(same ? n : n + 1, gen); };
      const tm = setTimeout(() => next(false), 12000);
      g.on('error', e => { if (e.type === 'peer-unavailable') next(true); else if (!done && this.fatal(e)) { done = true; clearTimeout(tm); this.netErr(gen); } else console.warn('[net] guest error', e.type); }); // 대기자가 방금 사라짐 → 같은 자리 재시도
      g.on('open', () => {
        if (gen !== this.gen) return;
        const c = g.connect(id, { reliable: true });
        c.on('open', () => { if (done || gen !== this.gen) return c.close(); done = true; clearTimeout(tm); this.attach(c, gen); c.send({ t: 'hello' }); });
        c.on('close', () => { if (!this.conn) next(false); }); // 대기자가 다른 사람과 먼저 매칭됨 → 다음 자리
      });
    }
    host() {
      this.reset(); const gen = this.gen;
      const tryCode = () => {
        if (gen !== this.gen) return;
        const code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join(''), p = this.mk(PREFIX + 'r' + code);
        p.on('open', () => { if (gen !== this.gen) return; this.waiting = true; this.incoming(p, gen); this.h.msg({ t: 'room', code }); });
        p.on('error', e => { if (e.type === 'unavailable-id') { try { p.destroy(); } catch { } tryCode(); } else { console.warn('[net] host error', e.type); if (this.fatal(e)) this.netErr(gen); } });
      };
      tryCode();
    }
    join(code) {
      this.reset(); const gen = this.gen; code = String(code || '').toUpperCase().trim();
      if (code.length !== 4) return this.h.msg({ t: 'err', msg: '방 코드는 4글자입니다' });
      const g = this.mk(); let done = false;
      const fail = msg => { if (done || gen !== this.gen) return; done = true; clearTimeout(tm); this.reset(); this.h.msg({ t: 'err', msg }); };
      const tm = setTimeout(() => fail('방에 연결하지 못했습니다 (코드를 확인하거나, 서로 네트워크가 직접 연결을 막고 있을 수 있어요)'), 10000);
      g.on('error', e => { if (e.type === 'peer-unavailable') fail('해당 코드의 방이 없습니다'); else if (this.fatal(e)) fail('매칭 중계 서버에 연결하지 못했습니다. 인터넷 연결을 확인하세요'); else console.warn('[net] join error', e.type); });
      g.on('open', () => {
        if (gen !== this.gen) return;
        const c = g.connect(PREFIX + 'r' + code, { reliable: true });
        c.on('open', () => { if (done || gen !== this.gen) return c.close(); done = true; clearTimeout(tm); this.attach(c, gen); c.send({ t: 'hello' }); });
      });
    }
  }
  // 2:2 팀전 연결: 방장(대기자) 1명 + 손님 3명의 별 모양 연결. 손님끼리는 직접 연결하지 않고 방장이 게임 메시지를 중계한다.
  //  - 랜덤: 대기 자리 t0..t7을 선점하면 방장, 이미 있으면 그 방장에게 접속. 4명이 모이면 방장이 시드와 슬롯(=팀)을 무작위로 정해 match 전송
  //  - 방 만들기/참가: 코드를 ID(u코드)로 등록. 슬롯은 입장 순서(방장 P1, 손님 P2·P3·P4 → P1·P2 팀 대 P3·P4 팀)
  //  - 콜백 msg: room{code} / lobby{n} / match{slot,seed,n,hs} / peer_left{s} / err{msg} / 그 외(deck·in·h)는 그대로 전달. 인터페이스는 Client와 같다(send/close/rtt) + mr(가장 느린 손님의 rtt)
  class TeamClient {
    constructor(h) { this.h = h; this.rtt = 0; this.mr = 0; this.peers = []; this.guests = []; this.conn = null; this.gen = 0; this.waiting = false; this.matched = false; this.isHost = false; this.hostSlot = 0; this.slot = 0; this.shuffle = false; this.timers = []; }
    send(o) {
      if (o.t === 'quick') this.quick(); else if (o.t === 'host') this.host(); else if (o.t === 'join') this.join(o.code);
      else if (o.t === 'cancel' || o.t === 'leave') this.reset(); else if (o.t === 'ping') return;
      else if (this.isHost) { for (const g of this.guests) if (g.c.open) g.c.send(o); }
      else if (this.conn && this.conn.open) this.conn.send(o);
    }
    close() { this.reset(); }
    reset() {
      this.gen++; this.waiting = false; this.matched = false; this.isHost = false; this.guests = []; this.conn = null; this.rtt = this.mr = 0;
      for (const t of this.timers) clearInterval(t); this.timers = [];
      for (const p of this.peers) { try { p.destroy(); } catch { } } this.peers = [];
    }
    mk(id) { const p = id ? new Peer(id, { debug: 0 }) : new Peer({ debug: 0 }); this.peers.push(p); return p; }
    fatal(e) { return !!e && ['network', 'server-error', 'socket-error', 'socket-closed', 'browser-incompatible', 'ssl-unavailable', 'invalid-key'].includes(e.type); }
    netErr(gen) { if (gen !== this.gen || this.matched) return; this.reset(); this.h.msg({ t: 'err', msg: '매칭 중계 서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 보세요' }); }
    lobbyUpdate() { const n = 1 + this.guests.length; for (const g of this.guests) if (g.c.open) g.c.send({ t: 'lobby', n }); this.h.msg({ t: 'lobby', n }); }
    mrUpdate() { this.mr = Math.max(0, ...this.guests.map(g => g.rtt)); for (const g of this.guests) if (g.c.open) g.c.send({ t: 'mr', v: this.mr }); this.h.pong && this.h.pong(this); }
    hosting(peer, gen) { // 방장: 손님이 hello를 보내면 명단에 넣고, 3명이 모이면 매칭 확정
      this.isHost = true; this.waiting = true;
      peer.on('connection', c => {
        if (gen !== this.gen || !this.waiting || this.guests.length >= 3) { c.on('open', () => c.close()); return; }
        const g = { c, slot: -1, rtt: 0, ok: false };
        c.on('data', d => {
          if (gen !== this.gen || !d || typeof d.t !== 'string') return;
          if (d.t === 'hello') { if (g.ok || !this.waiting || this.guests.length >= 3) { c.close(); return; } g.ok = true; this.guests.push(g); this.lobbyUpdate(); if (this.guests.length === 3) this.begin(); }
          else if (d.t === 'p') c.send({ t: 'q', ts: d.ts });
          else if (d.t === 'q') { g.rtt = performance.now() - d.ts; this.mrUpdate(); }
          else if (g.ok && this.matched) { for (const o of this.guests) if (o !== g && o.c.open) o.c.send(d); this.h.msg(d); } // 손님이 보낸 게임 메시지: 나머지 손님에게 중계 + 내 게임에 전달
        });
        c.on('close', () => {
          if (gen !== this.gen || !g.ok || !this.guests.includes(g)) return;
          this.guests.splice(this.guests.indexOf(g), 1);
          if (!this.matched) this.lobbyUpdate();
          else { const m = { t: 'peer_left', s: g.slot }; for (const o of this.guests) if (o.c.open) o.c.send(m); this.h.msg(m); }
        });
      });
    }
    begin() { // 4명 확정: 슬롯 배정(랜덤 매칭은 섞음) + 시드
      this.waiting = false; this.matched = true;
      const slots = [0, 1, 2, 3]; if (this.shuffle) for (let i = 3; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [slots[i], slots[j]] = [slots[j], slots[i]]; }
      const seed = Math.floor(Math.random() * 0x100000000); this.slot = slots[0]; this.guests.forEach((g, i) => { g.slot = slots[i + 1]; });
      for (const g of this.guests) g.c.send({ t: 'match', slot: g.slot, seed, n: 4, hs: this.slot });
      this.timers.push(setInterval(() => { for (const g of this.guests) if (g.c.open) g.c.send({ t: 'p', ts: performance.now() }); }, 2000));
      this.h.msg({ t: 'match', slot: this.slot, seed, n: 4, hs: this.slot });
    }
    guestConn(g, id, gen, accept, reject) { // 손님: 방장에게 접속해 hello. 방장의 lobby 응답이 오면 수락, 그 전에 끊기면 reject
      const c = g.connect(id, { reliable: true }); let ok = false;
      c.on('open', () => { if (gen !== this.gen) return c.close(); c.send({ t: 'hello' }); });
      c.on('data', d => {
        if (gen !== this.gen || !d || typeof d.t !== 'string') return;
        if (d.t === 'p') { c.send({ t: 'q', ts: d.ts }); return; }
        if (d.t === 'q') { this.rtt = performance.now() - d.ts; this.h.pong && this.h.pong(this); return; }
        if (d.t === 'mr') { this.mr = +d.v || 0; return; }
        if (d.t === 'lobby' && !ok) { ok = true; this.conn = c; this.waiting = true; this.timers.push(setInterval(() => { if (c.open) c.send({ t: 'p', ts: performance.now() }); }, 2000)); accept(); }
        if (!ok) return;
        if (d.t === 'match') { this.matched = true; this.hostSlot = d.hs; }
        this.h.msg(d);
      });
      c.on('close', () => {
        if (gen !== this.gen) return;
        if (!ok) { reject(); return; }
        this.conn = null; this.waiting = false; this.h.msg({ t: 'peer_left', s: this.matched ? this.hostSlot : undefined });
      });
    }
    quick() { this.reset(); this.shuffle = true; this.slotTry(0, this.gen); }
    slotTry(n, gen) {
      if (gen !== this.gen) return;
      if (n >= SLOTS) { setTimeout(() => this.slotTry(0, gen), 1500); return; }
      const id = PREFIX + 't' + n, p = this.mk(id);
      p.on('open', () => { if (gen === this.gen) { this.hosting(p, gen); this.lobbyUpdate(); } });
      p.on('error', e => {
        if (e.type !== 'unavailable-id') { console.warn('[net] team slot error', e.type); return this.fatal(e) ? this.netErr(gen) : undefined; }
        try { p.destroy(); } catch { } this.guest(id, n, gen); // 이미 방장이 있음 → 그 방장에게 접속
      });
    }
    guest(id, n, gen) {
      if (gen !== this.gen) return;
      const g = this.mk(); let done = false;
      const next = same => { if (done) return; done = true; clearTimeout(tm); try { g.destroy(); } catch { } this.slotTry(same ? n : n + 1, gen); };
      const tm = setTimeout(() => next(false), 12000);
      g.on('error', e => { if (e.type === 'peer-unavailable') next(true); else if (!done && this.fatal(e)) { done = true; clearTimeout(tm); this.netErr(gen); } else console.warn('[net] team guest error', e.type); });
      g.on('open', () => { if (gen !== this.gen) return; this.guestConn(g, id, gen, () => { done = true; clearTimeout(tm); }, () => next(false)); }); // 방장이 가득 찼거나 사라짐 → 다음 자리
    }
    host() {
      this.reset(); this.shuffle = false; const gen = this.gen;
      const tryCode = () => {
        if (gen !== this.gen) return;
        const code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join(''), p = this.mk(PREFIX + 'u' + code);
        p.on('open', () => { if (gen !== this.gen) return; this.hosting(p, gen); this.h.msg({ t: 'room', code }); this.lobbyUpdate(); });
        p.on('error', e => { if (e.type === 'unavailable-id') { try { p.destroy(); } catch { } tryCode(); } else { console.warn('[net] team host error', e.type); if (this.fatal(e)) this.netErr(gen); } });
      };
      tryCode();
    }
    join(code) {
      this.reset(); const gen = this.gen; code = String(code || '').toUpperCase().trim();
      if (code.length !== 4) return this.h.msg({ t: 'err', msg: '방 코드는 4글자입니다' });
      const g = this.mk(); let done = false;
      const fail = msg => { if (done || gen !== this.gen) return; done = true; clearTimeout(tm); this.reset(); this.h.msg({ t: 'err', msg }); };
      const tm = setTimeout(() => fail('방에 연결하지 못했습니다 (코드를 확인하거나, 방이 가득 찼거나, 네트워크가 직접 연결을 막고 있을 수 있어요)'), 10000);
      g.on('error', e => { if (e.type === 'peer-unavailable') fail('해당 코드의 방이 없습니다'); else if (this.fatal(e)) fail('매칭 중계 서버에 연결하지 못했습니다. 인터넷 연결을 확인하세요'); else console.warn('[net] team join error', e.type); });
      g.on('open', () => { if (gen !== this.gen) return; this.guestConn(g, PREFIX + 'u' + code, gen, () => { done = true; clearTimeout(tm); }, () => fail('방이 가득 찼거나 입장할 수 없습니다')); });
    }
  }
  const Net = { STEP, PRE, Lockstep, hashState, Client, TeamClient };
  if (typeof module !== 'undefined') module.exports = Net; else root.Net = Net;
})(typeof window !== 'undefined' ? window : globalThis);
