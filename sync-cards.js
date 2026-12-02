// cards.csv → 웹판용 cards.js 생성. cards.csv 수정 후 `node sync-cards.js` 실행.
// `node sync-cards.js --check`: cards.js 가 원본과 다르면 종료 코드 1(쓰지 않음).
const fs = require('fs');
const csv = fs.readFileSync('cards.csv', 'utf8');
const js = 'window.CARDS_CSV = ' + JSON.stringify(csv) + ';\n'; // file://에서도 fetch 없이 읽히도록 스크립트로 임베드
if (process.argv.includes('--check')) {
  if (!fs.existsSync('cards.js') || fs.readFileSync('cards.js', 'utf8') !== js) { console.error('cards.csv와 cards.js가 다름: node sync-cards.js 실행'); process.exit(1); }
  console.log('카드 데이터 일치');
} else {
  fs.writeFileSync('cards.js', js);
  console.log('동기화 완료:', csv.trim().split('\n').length - 1, '장');
}
