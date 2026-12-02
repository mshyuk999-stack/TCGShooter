// 온라인 대전 네트워크(웹판). 브라우저: <script src="net.js"> → 전역 Net. Node: require('./net.js') (테스트용, Client 제외).
// 방식: 결정적 락스텝. 서버는 매칭·중계만 하고 게임은 두 PC가 같은 시드/같은 입력으로 각자 시뮬레이션한다(sim.js의 opts.seed).
//  - 고정 60Hz 틱. 틱 t의 입력(양쪽)이 모두 모여야 t를 실행. 내 입력은 (현재 틱 + delay)번 틱 것으로 미리 보낸다(입력 지연 = 지연 흡수 버퍼).
//  - 가끔 상태 해시를 교환해 동기 어긋남(desync)을 감지한다.
(function (root) {
  const STEP = 1 / 60, PRE = 5, HASH_EVERY = 120;
  const NEUTRAL = () => [0, 0, -1, 0]; // [dx, dy, sel, redraw]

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
    for (const p of [s.p1, s.p2]) { mix(p.x); mix(p.y); mix(p.lives); mix(p.mana); mix(p.inv); mix(p.hand.length); mix(p.deck.length); mix(p.grave.length); mix(p.traps.length); mix(p.freeze); for (const c of p.hand) for (let i = 0; i < c.length; i++) mix(c.charCodeAt(i)); }
    mix(s.active); mix(s.spawned); mix(s.ser); mix(s.el); mix(s.t);
    for (const b of s.pool) if (b.active) { mix(b.x); mix(b.y); }
    return h >>> 0;
  }

  // 서버 접속(브라우저 전용). 서버 → 클라: wait/room/match/peer_left/err/pong, 상대가 보낸 메시지는 그대로 전달됨
  class Client {
    constructor(url, h) {
      this.h = h; this.rtt = 0; this.ws = new WebSocket(url);
      this.ws.onopen = () => { h.open && h.open(); this.ping(); this.timer = setInterval(() => this.ping(), 2000); };
      this.ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } if (m.t === 'pong') { this.rtt = performance.now() - m.ts; this.online = m.n; h.pong && h.pong(this); } else h.msg(m); };
      this.ws.onclose = () => { clearInterval(this.timer); h.close && h.close(); };
      this.ws.onerror = () => h.error && h.error();
    }
    ping() { this.send({ t: 'ping', ts: performance.now() }); }
    send(o) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
    close() { clearInterval(this.timer); try { this.ws.close(); } catch { } }
  }

  const Net = { STEP, PRE, Lockstep, hashState, Client };
  if (typeof module !== 'undefined') module.exports = Net; else root.Net = Net;
})(typeof window !== 'undefined' ? window : globalThis);
