// 매칭 로직(전송 계층과 분리: 순수 로직). 플레이어 객체 = { send(obj), ... } — 서버가 접속마다 하나씩 만든다.
// 클라 → 서버: quick(빠른 매칭) / host(방 만들기) / join(코드) / cancel / 상대에게 중계할 메시지(RELAY 목록)
// 서버 → 클라: room{code} / match{side,seed} / peer_left / err{msg}
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0/O/1/I 제외
const RELAY = new Set(['deck', 'in', 'h']);

class Lobby {
  constructor(rand = Math.random) { this.rand = rand; this.queue = []; this.rooms = new Map(); this.players = new Set(); }
  get stats() { return { n: this.players.size, q: this.queue.length }; }

  add(p) { p.state = 'idle'; p.peer = null; p.code = null; this.players.add(p); }
  remove(p) { this.cancel(p); if (p.peer) { const o = p.peer; p.peer = null; o.peer = null; o.state = 'idle'; o.send({ t: 'peer_left' }); } this.players.delete(p); }

  quick(p) {
    if (p.state !== 'idle') return;
    const o = this.queue.shift();
    if (o) this.pair(o, p); else { this.queue.push(p); p.state = 'queued'; }
  }
  host(p) {
    if (p.state !== 'idle') return;
    let code; do { code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(this.rand() * CODE_CHARS.length)]).join(''); } while (this.rooms.has(code));
    this.rooms.set(code, p); p.state = 'hosting'; p.code = code; p.send({ t: 'room', code });
  }
  join(p, code) {
    if (p.state !== 'idle') return;
    code = String(code || '').toUpperCase().trim();
    const o = this.rooms.get(code);
    if (!o) return p.send({ t: 'err', msg: '해당 코드의 방이 없습니다' });
    this.rooms.delete(code); o.code = null; this.pair(o, p);
  }
  cancel(p) {
    if (p.state === 'queued') this.queue.splice(this.queue.indexOf(p), 1);
    else if (p.state === 'hosting') this.rooms.delete(p.code);
    if (p.state === 'queued' || p.state === 'hosting') { p.state = 'idle'; p.code = null; }
  }
  leave(p) { // 경기 중 나가기: 상대에게 통보
    if (!p.peer) return;
    const o = p.peer; p.peer = null; o.peer = null; p.state = o.state = 'idle'; o.send({ t: 'peer_left' });
  }
  pair(a, b) {
    const seed = Math.floor(this.rand() * 0x100000000), first = this.rand() < 0.5 ? a : b, second = first === a ? b : a;
    a.peer = b; b.peer = a; a.state = b.state = 'playing';
    first.send({ t: 'match', side: 'p1', seed }); second.send({ t: 'match', side: 'p2', seed });
  }
  // 한 접속에서 온 메시지 처리
  handle(p, m) {
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'ping') return p.send({ t: 'pong', ts: m.ts, ...this.stats });
    if (m.t === 'quick') return this.quick(p);
    if (m.t === 'host') return this.host(p);
    if (m.t === 'join') return this.join(p, m.code);
    if (m.t === 'cancel') return this.cancel(p);
    if (m.t === 'leave') return this.leave(p);
    if (RELAY.has(m.t) && p.peer) p.peer.send(m);
  }
}
module.exports = { Lobby, RELAY };
