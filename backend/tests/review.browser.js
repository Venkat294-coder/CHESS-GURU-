// Optional real-browser integration check using installed Edge and the existing ws dependency.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const WebSocket = require('ws');

process.env.PORT = '0';
process.env.ANALYSIS_NODES = '20000';
process.env.ANALYSIS_THREADS = '1';
process.env.ANALYSIS_HASH_MB = '16';
const { server, shutdown } = require('../server');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chess-review-'));
const screenshots = path.resolve(__dirname, '../../.qa');
const edge = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const browser = spawn(edge, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let ws, sequence = 0;
const pending = new Map(), errors = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, description, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await pause(100); }
  throw new Error(`Timed out: ${description}`);
}
function command(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, method === 'Page.captureScreenshot' ? 30000 : 15000);
    pending.set(id, { resolve: result => { clearTimeout(timer); resolve(result); }, reject: error => { clearTimeout(timer); reject(error); } });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
async function evaluate(session, expression) {
  const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function page(url) {
  const { targetId } = await command('Target.createTarget', { url: 'about:blank', newWindow: true });
  const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
  await command('Runtime.enable', {}, sessionId);
  await command('Page.navigate', { url }, sessionId);
  await until(async () => evaluate(sessionId, "typeof resetResultAnalysis === 'function' && typeof socket !== 'undefined' && socket.connected"), 'page dependencies and socket');
  return sessionId;
}

(async () => {
  try {
    await require('./browserStartup')(server);
    const origin = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(`${origin}/chess/index.html`)).status, 200);
    await until(() => fs.existsSync(path.join(profile, 'DevToolsActivePort')), 'Edge debugger');
    const [port, browserPath] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
    ws = new WebSocket(`ws://127.0.0.1:${port}${browserPath}`);
    ws.on('message', data => {
      const message = JSON.parse(data);
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message)); else waiter.resolve(message.result);
    });
    await once(ws, 'open');
    const a = await page(`${origin}/chess/index.html`);
    await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, a);
    await command('Page.navigate', { url: origin }, a);
    await until(async () => evaluate(a, "document.querySelector('.play-button') !== null"), 'home page');
    await until(async () => evaluate(a, "document.querySelector('.chess-logo').complete"), 'home logo');
    fs.mkdirSync(screenshots, { recursive: true });
    for (const width of [390, 1440]) {
      await command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 }, a);
      await pause(200);
      const { data } = await command('Page.captureScreenshot', { format: 'png' }, a);
      fs.writeFileSync(path.join(screenshots, `home-${width}.png`), Buffer.from(data, 'base64'));
    }
    await evaluate(a, "document.querySelector('.play-button').click()");
    await until(async () => evaluate(a, "typeof resetResultAnalysis === 'function' && typeof socket !== 'undefined' && socket.connected"), 'direct mode selection');
    assert.equal(await evaluate(a, "document.querySelector('.screen.active').id"), 'modes-screen');
    assert.equal(await evaluate(a, "document.getElementById('home-screen')"), null);
    assert.equal(await evaluate(a, "document.querySelectorAll('#modes-screen .mode-card').length"), 3);
    for (const width of [320, 390, 1440]) {
      await command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 }, a);
      await pause(200);
      assert.equal(await evaluate(a, 'document.documentElement.scrollWidth <= innerWidth'), true);
      const { data } = await command('Page.captureScreenshot', { format: 'png' }, a);
      fs.writeFileSync(path.join(screenshots, `modes-${width}.png`), Buffer.from(data, 'base64'));
    }
    await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, a);
    await evaluate(a, "document.getElementById('mode-robot').click(); document.getElementById('start-match-btn').click(); for (const move of ['f3','e5','g4','Qh4#']) game.move(move); finishGame();");
    assert.equal(await evaluate(a, "document.getElementById('white-accuracy').textContent"), '—');
    await evaluate(a, "document.getElementById('cancel-review-btn').click();");
    assert.equal(await evaluate(a, "document.getElementById('white-accuracy').textContent"), '—');
    assert.equal(await evaluate(a, "document.getElementById('retry-review-btn').hidden"), false);
    await pause(1100);
    await evaluate(a, "document.getElementById('retry-review-btn').click();");
    await until(async () => evaluate(a, 'reviewCompleted && gameReview !== null'), 'native post-game review', 60000);
    await pause(1000);
    assert.equal(await evaluate(a, "document.getElementById('endgame-title').textContent"), 'Black wins!');
    assert.equal(await evaluate(a, "document.querySelectorAll('.result-stat').length"), 6);
    assert.equal(await evaluate(a, "document.getElementById('review-status').textContent"), '4/4 half-moves analysed');
    for (const width of [320, 390, 1440]) {
      await command('Emulation.setDeviceMetricsOverride', { width, height: width > 500 ? 1000 : 844, deviceScaleFactor: 1, mobile: width < 500 }, a);
      await pause(250);
      const bounds = await evaluate(a, "(() => { const r = document.querySelector('.endgame-dialog').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, width: innerWidth, overlayWidth: document.getElementById('endgame-overlay').clientWidth }; })()");
      fs.mkdirSync(screenshots, { recursive: true });
      const { data } = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, a);
      fs.writeFileSync(path.join(screenshots, `review-${width}.png`), Buffer.from(data, 'base64'));
      assert.ok(bounds.left >= 0 && bounds.right <= bounds.width && bounds.top >= 0, `result fits ${width}px: ${JSON.stringify(bounds)}`);
    }
    await evaluate(a, "document.getElementById('endgame-overlay').scrollTop = 10000;");
    assert.equal(await evaluate(a, "(() => { const r = document.getElementById('open-review-btn').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()"), true);
    assert.equal(await evaluate(a, "Boolean(document.querySelector('#review-screen #deep-review-btn'))"), true);
    assert.equal(await evaluate(a, 'gameReview.reviewMode'), 'standard');
    assert.equal(await evaluate(a, "document.getElementById('play-again-btn')"), null);
    assert.equal(await evaluate(a, "document.getElementById('open-review-btn').textContent"), 'Game Review');
    await evaluate(a, "document.getElementById('open-review-btn').click(); document.getElementById('review-first-btn').click(); document.getElementById('review-next-btn').click();");
    assert.equal(await evaluate(a, 'reviewStep'), 1);
    assert.ok(await evaluate(a, "document.querySelectorAll('#evaluation-graph .graph-point').length === 5"));
    await evaluate(a, "document.getElementById('review-new-game-btn').click();");
    assert.equal(await evaluate(a, 'game.history().length'), 0);
    // Verify that the existing playing engine still answers after the separate analysis engine ran.
    const robot = await evaluate(a, "new Promise(resolve => { socket.once('robot-move', resolve); socket.emit('request-robot-move', { requestId: 'browser-bot', fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1' }); })");
    assert.match(robot.bestMove, /^[a-h][1-8][a-h][1-8][qrbn]?$/);
    // Exercise the actual room UI, legal move transport, and a shared resignation review.
    const b = await page(`${origin}/chess/index.html`);
    await evaluate(a, "document.getElementById('mode-custom').click(); document.getElementById('create-room-btn').click();");
    await until(async () => evaluate(a, 'currentRoomCode.length === 10'), 'room creation');
    const room = await evaluate(a, 'currentRoomCode');
    await evaluate(b, `document.getElementById('mode-custom').click(); document.getElementById('room-code-input').value = ${JSON.stringify(room)}; document.getElementById('join-room-btn').click();`);
    await until(async () => evaluate(a, "!document.getElementById('start-room-match-btn').disabled"), 'both room participants');
    for (const width of [320, 390, 1440]) {
      await command('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 500 }, a);
      await pause(200);
      assert.equal(await evaluate(a, 'document.documentElement.scrollWidth <= innerWidth'), true);
      const { data } = await command('Page.captureScreenshot', { format: 'png' }, a);
      fs.writeFileSync(path.join(screenshots, `lobby-${width}.png`), Buffer.from(data, 'base64'));
    }
    await evaluate(a, "window.privateReviewEvents = []; socket.onAny((name, payload) => { if (name.startsWith('chess:review-')) window.privateReviewEvents.push({name, payload}); }); void 0;");
    await evaluate(a, "document.getElementById('start-room-match-btn').click();");
    await until(async () => (await evaluate(a, 'matchStarted')) && (await evaluate(b, 'matchStarted')), 'room start');
    const blocked = await evaluate(a, "new Promise(resolve => socket.emit('chess:request-review', { requestId: 'blocked', history: [] }, resolve))");
    assert.equal(blocked.success, false);
    await pause(1100);
    await evaluate(a, "game.move('e4'); handlePlayerMove();");
    await until(async () => evaluate(b, 'game.history().length === 1'), 'opponent move');
    await pause(500);
    assert.deepEqual(await evaluate(a, 'window.privateReviewEvents.filter(e => e.name !== \'chess:review-error\')'), []);
    await evaluate(b, "document.getElementById('quit-match-btn').click(); document.getElementById('confirm-quit-btn').click();");
    await until(async () => (await evaluate(a, 'reviewCompleted && gameReview !== null')) && (await evaluate(b, 'reviewCompleted && gameReview !== null')), 'shared room review', 60000);
    const reportA = await evaluate(a, 'gameReview'), reportB = await evaluate(b, 'gameReview');
    assert.deepEqual(reportA, reportB); assert.equal(reportA.moves.length, 1);
    assert.equal(await evaluate(a, "document.getElementById('endgame-title').textContent"), 'White wins!');
    assert.equal(await evaluate(b, "document.getElementById('endgame-title').textContent"), 'White wins!');
    await evaluate(b, "document.getElementById('endgame-menu-btn').click();");
    assert.equal(await evaluate(b, "document.querySelector('.screen.active').id"),'modes-screen');
    await pause(1100);
    const afterDeparture = await evaluate(a, "new Promise(resolve => { socket.once('chess:review-ready', payload => resolve(payload.review)); socket.emit('chess:request-review', { requestId: 'after-departure', roomCode: currentRoomCode }); })");
    assert.deepEqual(afterDeparture, reportA);
    assert.deepEqual(errors, []);
    console.log('Browser checks passed: 320/390/1440px results, private background review, atomic results, cancel/retry, reachable actions, move navigation, graph, new game, playing engine, active-room gate, identical multiplayer reports.');
  } finally {
    if (ws?.readyState === WebSocket.OPEN) { try { await command('Browser.close'); } catch (_) {} ws.close(); }
    browser.kill();
    await shutdown();
    // Resolve and verify the exact temporary directory before deleting a browser profile.
    const resolved = path.resolve(profile), root = path.resolve(os.tmpdir()) + path.sep;
    if (resolved.startsWith(root) && path.basename(resolved).startsWith('chess-review-')) {
      await pause(500);
      try { fs.rmSync(resolved, { recursive: true, force: true }); } catch (_) {}
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
