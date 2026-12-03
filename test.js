// 웹판 로직 점검: `node test.js`. 전 카드를 무료로 발동하고 AI끼리 3분 시뮬레이션해 예외·불변식 확인.
const assert = require('assert'), fs = require('fs'), Sim = require('./sim.js');
Sim.init(fs.readFileSync('cards.csv', 'utf8'));
const C = Sim.C, ids = Object.keys(Sim.Cards);
assert.strictEqual(ids.length, 40, '카드 40장');

// 카드 하나씩: 발동 후 5초 진행해도 예외 없고 탄 수는 상한 이하
for (const id of ids) {
  const s = Sim.makeState();
  Sim.playFree(s, s.p1, id, Sim.newInp());
  for (let i = 0; i < 300; i++) Sim.step(s, 1 / 60, Sim.newInp(), Sim.newInp());
  assert(s.active <= C.MAX_BULLETS, id + ' 탄 상한');
}

// AI 대 AI 전체 판: 끝까지 진행, 마나·생명 범위 유지
const s = Sim.makeState(), a1 = Sim.newAi(), a2 = Sim.newAi();
for (let i = 0; i < 180 * 60 + 10 && !s.over; i++) {
  Sim.step(s, 1 / 60, Sim.aiInput(s, s.p1, a1), Sim.aiInput(s, s.p2, a2));
  for (const p of [s.p1, s.p2]) assert(p.mana >= 0 && p.mana <= C.MANA_MAX && p.hand.length <= C.HAND && p.traps.length <= C.TRAPS);
}
assert(s.over && ['p1', 'p2', 'draw'].includes(s.result));
console.log('web test 통과, 결과', s.result, '/ 생성 탄', s.spawned);
