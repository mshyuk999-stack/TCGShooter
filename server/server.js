// 매칭·중계 서버: `cd server && npm install && npm start` (기본 포트 8080, PORT 환경변수로 변경)
// 게임 파일(index.html 등)도 같이 서빙하므로, 서버 PC 주소로 접속해도 되고(http://서버:8080) 각자 index.html을 열어 서버 주소만 입력해도 된다.
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const { Lobby } = require('./lobby');

const PORT = +process.env.PORT || 8080, ROOT = path.join(__dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.csv': 'text/csv; charset=utf-8' };
const FILES = new Set(['index.html', 'sim.js', 'cards.js', 'net.js']); // 이 목록만 서빙(서버 코드 노출 방지)

const server = http.createServer((req, res) => {
  const name = req.url.split('?')[0] === '/' ? 'index.html' : req.url.split('?')[0].slice(1);
  if (!FILES.has(name)) { res.writeHead(404); return res.end('not found'); }
  fs.readFile(path.join(ROOT, name), (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); res.end(buf);
  });
});

const lobby = new Lobby(), wss = new WebSocketServer({ server, maxPayload: 8192, perMessageDeflate: false });
wss.on('connection', (ws, req) => {
  req.socket.setNoDelay(true); // 작은 패킷 지연 방지(락스텝은 지연에 민감)
  const p = { send: o => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); } };
  lobby.add(p); ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', data => { let m; try { m = JSON.parse(data); } catch { return; } lobby.handle(p, m); });
  ws.on('close', () => lobby.remove(p));
  ws.on('error', () => { });
});
setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); } }, 15000); // 끊긴 접속 정리

server.listen(PORT, () => {
  const ips = Object.values(require('os').networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log(`TCGSHOOT 서버 실행 중 — 포트 ${PORT}`);
  console.log(`  같은 PC:   http://localhost:${PORT}`);
  for (const ip of ips) console.log(`  같은 네트워크: http://${ip}:${PORT}   (게임에서 서버 주소: ws://${ip}:${PORT})`);
  console.log('  인터넷 매칭은 이 포트를 열거나(포트포워딩) 클라우드에 올려서 쓰세요.');
});
