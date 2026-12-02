// 매칭 로직 점검: `node test-lobby.js` (네트워크 없이 Lobby만 검사)
const assert = require('assert'), { Lobby } = require('./lobby');
const mk = lobby => { const p = { log: [], send(o) { this.log.push(o); } }; lobby.add(p); return p; };
const last = (p, t) => [...p.log].reverse().find(m => m.t === t);

{ // 빠른 매칭: 두 번째가 들어오면 짝지어지고 시드 공유·진영은 서로 다름
  const L = new Lobby(), a = mk(L), b = mk(L), c = mk(L);
  L.handle(a, { t: 'quick' }); assert.strictEqual(L.stats.q, 1); assert(!last(a, 'match'));
  L.handle(b, { t: 'quick' }); const ma = last(a, 'match'), mb = last(b, 'match');
  assert(ma && mb && ma.seed === mb.seed && ma.side !== mb.side && L.stats.q === 0);
  L.handle(c, { t: 'quick' }); assert.strictEqual(L.stats.q, 1); // 경기 중인 사람과 섞이지 않음
  L.handle(a, { t: 'deck', deck: ['A01'] }); assert.deepStrictEqual(last(b, 'deck').deck, ['A01']); // 상대에게 중계
  L.handle(a, { t: 'hack', x: 1 }); assert(!last(b, 'hack')); // 허용 목록 밖 메시지는 중계 안 함
  L.handle(c, { t: 'in', k: 0, a: [] }); assert(!last(a, 'in') && !last(b, 'in')); // 짝 없는 사람의 메시지는 무시
  L.remove(a); assert(last(b, 'peer_left')); // 한쪽이 끊기면 상대에게 통보
  L.handle(b, { t: 'quick' }); assert(last(c, 'match')); // 남은 사람은 다시 매칭 가능
}
{ // 방 코드
  const L = new Lobby(), a = mk(L), b = mk(L), c = mk(L);
  L.handle(a, { t: 'host' }); const code = last(a, 'room').code; assert(/^[A-Z2-9]{4}$/.test(code));
  L.handle(b, { t: 'join', code: 'ZZZZ' }); assert(last(b, 'err'));
  L.handle(b, { t: 'join', code: code.toLowerCase() }); assert(last(a, 'match') && last(b, 'match')); // 소문자 입력 허용
  L.handle(c, { t: 'join', code }); assert(last(c, 'err')); // 이미 쓴 코드
}
{ // 취소·접속 종료 시 대기열/방 정리
  const L = new Lobby(), a = mk(L), b = mk(L);
  L.handle(a, { t: 'quick' }); L.handle(a, { t: 'cancel' }); assert.strictEqual(L.stats.q, 0);
  L.handle(b, { t: 'host' }); const code = last(b, 'room').code; L.remove(b); assert(!L.rooms.has(code));
  L.handle(a, { t: 'ping', ts: 5 }); const pg = last(a, 'pong'); assert(pg.ts === 5 && pg.n === 1);
}
console.log('lobby test 통과');
