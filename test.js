// 웹판 로직 점검: `node test.js`. 전 카드를 무료로 발동하고 AI끼리 3분 시뮬레이션해 예외·불변식 확인.
const assert = require('assert'), fs = require('fs'), Sim = require('./sim.js');
Sim.init(fs.readFileSync('cards.csv', 'utf8'));
const C = Sim.C, ids = Object.keys(Sim.Cards);
assert.strictEqual(ids.length, 40, '카드 40장');

// 튜토리얼을 오래 읽어도 제한 시간과 레이저 난이도는 그대로이고, 명상과 회피는 진행된다.
{
  const practice = Sim.makeState(null, { practice: true });
  const tick = inp => Sim.step(practice, 1 / 60, inp, Sim.newInp());
  for (let i = 0; i < (C.TIME + 1) * 60; i++) tick(Sim.newInp());
  assert(!practice.over && practice.t === C.TIME);
  practice.p1.mana = 0;
  tick({ ...Sim.newInp(), med: true });
  for (let i = 1; i < 60; i++) tick(Sim.newInp());
  assert(Math.abs(practice.p1.mana - 1) < 1e-6, '연습 명상은 초당 마나 1 회복');
  for (let i = 0; i < C.MED_T * 60; i++) tick(Sim.newInp());
  assert.strictEqual(practice.p1.med, 0);
  const opening = Sim.makeState();
  for (const game of [opening, practice]) Sim.playFree(game, game.p2, 'A13', Sim.newInp());
  assert.strictEqual(practice.fxs[0].h, opening.fxs[0].h, '레이저 너비 유지');
  for (let i = 0; i < 130; i++) tick({ ...Sim.newInp(), dy: -1 });
  assert(!practice.fxs.length && practice.p1.lives === C.LIVES, '레이저 회피');
}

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
