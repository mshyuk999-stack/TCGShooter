// 온라인 락스텝 점검: `node test-net.js`. 두 클라이언트(가상 네트워크 지연·지터·프레임 흔들림)가 같은 결과(해시·승패)를 내는지 확인.
const assert = require('assert'), fs = require('fs'), Sim = require('./sim.js'), Net = require('./net.js');
Sim.init(fs.readFileSync('cards.csv', 'utf8'));

function run(seed, latMs, jitMs, label) {
  const rng = (() => { let a = seed * 7919 + 1; return () => (a = (a * 16807) % 2147483647) / 2147483647; })(); // 테스트 자체 난수(입력·지연용)
  const decks = { p1: Sim.Deck.slice(0, 10), p2: Sim.Deck.slice(20, 30) };
  const wire = { a: [], b: [] }; let now = 0; // 수신 대기열(도착 시각 포함)
  const mk = (side, to, from) => {
    const s = Sim.makeState(decks, { seed }); s.p1.lives = s.p2.lives = 99; // 3분 전부(카드·증가율 구간 포함) 돌리도록 생명 늘림. 양쪽 같게
    let pend = -1; // 슬롯을 한 번 선택하고 다음 틱에 같은 슬롯을 다시 눌러 발동
    const c = { s, desync: 0, ls: new Net.Lockstep({ side, send: m => wire[to].push({ at: now + latMs + rng() * jitMs, m: JSON.parse(JSON.stringify(m)) }),
      sample: () => { let sel = -1; if (pend >= 0) { sel = pend; pend = -1; } else if (rng() < 0.1) { sel = pend = Math.floor(rng() * 7); }
        return [Math.floor(rng() * 3) - 1, Math.floor(rng() * 3) - 1, sel, rng() < 0.01 ? 1 : 0]; },
      step: (a, b) => Sim.step(s, Net.STEP, { dx: a[0], dy: a[1], sel: a[2], redraw: !!a[3] }, { dx: b[0], dy: b[1], sel: b[2], redraw: !!b[3] }),
      hash: () => Net.hashState(s), onDesync: () => c.desync++, delay: Math.ceil(latMs / 16.7) + 3 }), from };
    return c;
  };
  const A = mk('p1', 'b', 'a'), B = mk('p2', 'a', 'b');
  // 두 쪽 모두 같은 deck 인자를 받았지만, 각자 자기 입력 기준으로 p1/p2 순서를 맞춰 step에 넣는다(Lockstep이 side로 처리)
  let t = 0;
  while (t < 600000 && !(A.s.over && B.s.over)) {
    now += 1; t++;
    for (const c of [A, B]) { // 도착한 메시지 전달
      const q = wire[c.from]; for (let i = 0; i < q.length;) { if (q[i].at <= now) { c.ls.recv(q[i].m); q.splice(i, 1); } else i++; }
    }
    if (t % 7 === 0) A.ls.update(0.007 * (0.5 + rng())); // 프레임 간격을 일부러 흔듦(A·B 속도 다름)
    if (t % 5 === 0) B.ls.update(0.005 * (0.8 + rng() * 0.6));
  }
  assert(A.s.over && B.s.over, label + ': 종료되지 않음');
  assert.strictEqual(A.desync + B.desync, 0, label + ': 동기 불일치 감지됨');
  assert.strictEqual(Net.hashState(A.s), Net.hashState(B.s), label + ': 최종 상태 해시 다름');
  assert.strictEqual(A.s.result, B.s.result, label + ': 승패 다름');
  console.log(`${label} 통과 — 결과 ${A.s.result}, 틱 ${A.ls.tick}/${B.ls.tick}, 생성 탄 ${A.s.spawned}`);
}
run(12345, 20, 10, '지연 20ms');
run(777, 80, 40, '지연 80ms+지터');
run(2024, 150, 80, '지연 150ms+지터');
console.log('net test 통과');
