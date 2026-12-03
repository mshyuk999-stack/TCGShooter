// 온라인 대전 네트워크(웹판). 브라우저: <script src="net.js"> → 전역 Net. Node: require('./net.js') (테스트용, Client 제외).
// 방식: 결정적 락스텝. 매칭만 PeerJS 공개 중계가 하고(이후 PC끼리 직접 통신) 게임은 두 PC가 같은 시드/같은 입력으로 각자 시뮬레이션한다(sim.js의 opts.seed).
//  - 고정 60Hz 틱. 틱 t의 입력(양쪽)이 모두 모여야 t를 실행. 내 입력은 (현재 틱 + delay)번 틱 것으로 미리 보낸다(입력 지연 = 지연 흡수 버퍼).
//  - 가끔 상태 해시를 교환해 동기 어긋남(desync)을 감지한다.
(function (root) {
  const STEP = 1 / 60, PRE = 5, HASH_EVERY = 120;
  const NEUTRAL = () => [0, 0, -1, 0, 0]; // [dx, dy, sel, redraw, med]

  // cfg: { send(msg), sample()→[dx,dy,sel,redraw], step(inp1,inp2), hash()→int, side:'p1'|'p2', delay?, onDesync(tick), onTimeout() }
  class Lockstep {
    constructor(cfg) {
      this.cfg = cfg; this.side = cfg.side; this.delay = cfg.delay || PRE;
      this.tick = 0; this.acc = 0; this.sent = PRE; this.done = false; this.waitT = 0; this.waiting = false;
      this.mine = new Map(); this.theirs = new Map(); this.hMine = new Map(); this.hTheirs = new Map(); this.out = [];
      for (let t = 0; t < PRE; t++) { this.mine.set(t, NEUTRAL()); this.theirs.set(t, NEUTRAL()); } // 초기 PRE틱은 양쪽 무입력으로 합의
    }
    recv(m) {
      if (m.t === 'in') m.a.forEach((a, i) => this.theirs.set(m.k + i, a));
      else if (m.t === 'h') { const mine = this.hMine.get(m.k); if (mine === undefined) this.hTheirs.set(m.k, m.h); else this.check(m.k, mine, m.h); }
    }
    check(k, a, b) { this.hMine.delete(k); this.hTheirs.delete(k); if (a !== b && !this.desync) { this.desync = true; this.cfg.onDesync && this.cfg.onDesync(k); } }
    // 실제 경과 시간 dt(초)만큼 진행. 실행한 틱 수 반환
    update(dt) {
      if (this.done) return 0;
      this.acc = Math.min(this.acc + dt, 0.5); let n = 0;
      while (this.acc >= STEP && n < 8) {
        while (this.sent <= this.tick + this.delay) { const a = this.cfg.sample(); this.mine.set(this.sent, a); this.out.push(a); this.sent++; }
        this.flush(n === 0 ? 0 : 1);
        const a = this.mine.get(this.tick), b = this.theirs.get(this.tick);
        if (!a || !b) { this.waiting = true; break; }
        this.waiting = false; this.waitT = 0;
        this.mine.delete(this.tick); this.theirs.delete(this.tick);
        this.cfg.step(this.side === 'p1' ? a : b, this.side === 'p1' ? b : a);
        this.tick++; this.acc -= STEP; n++;
        if (this.tick % HASH_EVERY === 0) {
          const h = this.cfg.hash(), t = this.hTheirs.get(this.tick);
          this.cfg.send({ t: 'h', k: this.tick, h });
          if (t === undefined) this.hMine.set(this.tick, h); else this.check(this.tick, h, t);
        }
      }
      this.flush(0);
      if (this.waiting) { this.waitT += dt; if (this.waitT > 10 && this.cfg.onTimeout) { this.waitT = -1e9; this.cfg.onTimeout(); } } else this.waitT = 0;
      return n;
    }
    flush() { if (!this.out.length) return; this.cfg.send({ t: 'in', k: this.sent - this.out.length, a: this.out }); this.out = []; }
  }

  // 상태 해시: 게임에 영향을 주는 값만 정수로 섞는다
  function hashState(s) {
    let h = 2166136261 >>> 0; const mix = v => { h = Math.imul(h ^ (Math.round(v * 100) | 0), 16777619) >>> 0; };
    for (const p of [s.p1, s.p2]) { mix(p.x); mix(p.y); mix(p.lives); mix(p.mana); mix(p.inv); mix(p.hand.length); mix(p.deck.length); mix(p.grave.length); mix(p.traps.length); mix(p.freeze); mix(p.med); for (const c of p.hand) for (let i = 0; i < c.length; i++) mix(c.charCodeAt(i)); }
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
  const Net = { STEP, PRE, Lockstep, hashState, Client };
  if (typeof module !== 'undefined') module.exports = Net; else root.Net = Net;
})(typeof window !== 'undefined' ? window : globalThis);
