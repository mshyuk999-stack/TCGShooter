// 온라인 락스텝 점검: `node test-net.js`. 여러 클라이언트(가상 네트워크 지연·지터·프레임 흔들림)가 같은 결과(해시·승패)를 내는지 확인. n=2(1:1) / n=4(2:2 팀전)
const assert = require('assert'), fs = require('fs'), Sim = require('./sim.js'), Net = require('./net.js');
Sim.init(fs.readFileSync('cards.csv', 'utf8'));

function run(seed, latMs, jitMs, label, n = 2) {
  const rng = (() => { let a = seed * 7919 + 1; return () => (a = (a * 16807) % 2147483647) / 2147483647; })(); // 테스트 자체 난수(입력·지연용)
  const decks = {}; for (let i = 0; i < n; i++) decks['p' + (i + 1)] = Sim.Deck.slice(i * 10, i * 10 + 10);
  const wire = Array.from({ length: n }, () => []); let now = 0; // 수신 대기열(도착 시각 포함)
  const cs = Array.from({ length: n }, (_, me) => {
    const s = Sim.makeState(decks, { seed, n: n === 4 ? 4 : undefined }); for (const p of s.players) p.lives = 99; // 3분 전부(카드·증가율 구간 포함) 돌리도록 생명 늘림. 모두 같게
    let pend = -1; // 슬롯을 한 번 선택하고 다음 틱에 같은 슬롯을 다시 눌러 발동
    const c = { s, me, desync: 0, ls: new Net.Lockstep({ n, me, send: m => { for (let j = 0; j < n; j++) if (j !== me) wire[j].push({ at: now + latMs + rng() * jitMs, m: JSON.parse(JSON.stringify(m)) }); },
      sample: () => { let sel = -1; if (pend >= 0) { sel = pend; pend = -1; } else if (rng() < 0.1) { sel = pend = Math.floor(rng() * 7); }
        return [Math.floor(rng() * 3) - 1, Math.floor(rng() * 3) - 1, sel, rng() < 0.01 ? 1 : 0]; },
      step: ins => Sim.step(s, Net.STEP, ...ins.map(a => ({ dx: a[0], dy: a[1], sel: a[2], redraw: !!a[3] }))),
      hash: () => Net.hashState(s), onDesync: () => c.desync++, delay: Math.ceil(latMs / 16.7) + 3 }) };
    return c;
  });
  let t = 0;
  while (t < 900000 && !cs.every(c => c.s.over)) {
    now += 1; t++;
    for (const c of cs) { const q = wire[c.me]; for (let i = 0; i < q.length;) { if (q[i].at <= now) { c.ls.recv(q[i].m); q.splice(i, 1); } else i++; } } // 도착한 메시지 전달
    cs.forEach((c, i) => { if (t % (5 + i) === 0) c.ls.update((0.005 + 0.001 * i) * (0.5 + rng())); }); // 프레임 간격을 일부러 흔듦(쪽마다 속도 다름)
  }
  const A = cs[0];
  assert(cs.every(c => c.s.over), label + ': 종료되지 않음');
  assert.strictEqual(cs.reduce((a, c) => a + c.desync, 0), 0, label + ': 동기 불일치 감지됨');
  for (const c of cs) { assert.strictEqual(Net.hashState(c.s), Net.hashState(A.s), label + ': 최종 상태 해시 다름'); assert.strictEqual(c.s.result, A.s.result, label + ': 승패 다름'); }
  console.log(`${label} 통과 — 결과 ${A.s.result}, 틱 ${cs.map(c => c.ls.tick).join('/')}, 생성 탄 ${A.s.spawned}`);
}
run(12345, 20, 10, '1:1 지연 20ms');
run(777, 80, 40, '1:1 지연 80ms+지터');
run(2024, 150, 80, '1:1 지연 150ms+지터');
run(31337, 60, 30, '2:2 지연 60ms+지터', 4);
run(4242, 160, 80, '2:2 지연 160ms+지터', 4);
console.log('net test 통과');
