const { spawn } = require('child_process');
const { randomInt } = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const readline = require('readline');
const express = require('express');
const cors = require('cors');
const {securityPolicy,RoomClock,timeoutWinner}=require('./utils/securityPolicy');
const { Server } = require('socket.io');
const stockfish = require('stockfish');
const { Chess } = require('chess.js');
const registerChessSocket = require('./sockets/chessSocket');
const { getVerifiedRoomHistory } = registerChessSocket;
const { LiveAnalysisService } = require('./utils/liveAnalysisService');
const { reviewIdentity } = require('./utils/reviewIdentity');

const PORT = process.env.PORT || 3000;
const ENGINE_DEPTH = 12;
const ENGINE_TIMEOUT_MS = 3000;
const ENGINE_STOP_TIMEOUT_MS = 3000;
const MAX_QUEUED_REQUESTS = 24;
const ENGINE_PATH = stockfish.findEngine('lite-single');

const app = express();
const policy=securityPolicy();
app.disable('x-powered-by');
app.use(policy.headers);
app.use((req,res,next)=>{if(['/script.js','/style.css','/assets/chess-logo-prompt.txt'].includes(req.path))return res.sendStatus(404);next();});
app.use(cors({origin:false}));
app.use(express.static(path.join(__dirname, '..', 'frontend'),{dotfiles:'deny',index:'index.html',redirect:false}));
const server = http.createServer(app);
server.requestTimeout=15000;server.headersTimeout=10000;server.keepAliveTimeout=5000;server.maxRequestsPerSocket=100;server.maxConnections=256;
const io = new Server(server, {
  maxHttpBufferSize:524288,
  serveClient:true,
  allowRequest:(request,done)=>done(null,policy.accepts(request.headers.origin,request.headers.host)),
  cors:{origin:(origin,done)=>{try{done(null,!origin||policy.accepts(origin,new URL(origin).host));}catch{done(null,false);}},methods:['GET','POST']}
});

const rooms = new Map();
const MAX_ROOMS=128,ROOM_TTL_MS=30*60*1000;
const activeRoom=socket=>[...rooms.values()].some(r=>r.started&&!r.ended&&[r.hostId,r.guestId].includes(socket.id));
const memberRoom=socket=>[...rooms.values()].some(r=>[r.hostId,r.guestId].includes(socket.id) && !r.departed?.has(socket.id));
function endRoom(roomCode,room,reason,winner){
 if(room.ended)return;
 room.ended=true;room.touched=Date.now();room.clock?.stop();startRoomAnalysis(room);
 io.to(roomCode).emit('chess:room-game-ended',{roomCode,reason,winner});
}
function endRoomOnTime(code,room,flag){
 const winner=timeoutWinner(room.game,flag);
 endRoom(code,room,winner?'Time ran out':'Time ran out — insufficient mating material',winner);
}
const roomTimer=setInterval(()=>{
 for(const [code,room] of rooms){
  if(room.started&&!room.ended){const flag=room.clock.sync();if(flag)endRoomOnTime(code,room,flag);else io.to(code).emit('chess:clock',{roomCode:code,...room.clock.snapshot()});}
  else if(Date.now()-(room.touched||Date.now())>ROOM_TTL_MS){room.reviewController?.abort();reviewService.dispose(room.analysisSession);io.to(code).emit('room-closed',{roomCode:code,message:'This room expired.'});for(const id of [room.hostId,room.guestId])io.sockets.sockets.get(id)?.leave(code);rooms.delete(code);}
 }
},1000);roomTimer.unref();
const connections=new Map();
io.use((socket,next)=>{const ip=socket.handshake.address,count=connections.get(ip)||0;if(count>=16||io.engine.clientsCount>128)return next(new Error('Server connection capacity reached.'));connections.set(ip,count+1);socket.once('disconnect',()=>{const n=(connections.get(ip)||1)-1;if(n)connections.set(ip,n);else connections.delete(ip);});next();});
const reviewService = new LiveAnalysisService();
const getReviewIdentity = reviewIdentity(reviewService);
app.get('/api/analysis/config', (request, response) => {
  response.set('Cache-Control', 'no-store').json(getReviewIdentity());
});
console.log('Chess review configuration:', JSON.stringify(getReviewIdentity()));
const reviewReady = reviewService.warm();

function queueRoomAnalysis(roomCode, room) {
  setImmediate(() => {
    if (rooms.get(roomCode) !== room || !room.started) return;
    try {
      room.analysisSession ||= reviewService.createSession(room.initialFen);
      reviewService.observe(room.analysisSession, getVerifiedRoomHistory(room));
    } catch (error) { console.warn('Background room analysis:', error.message); }
  });
}
function leaveFinishedRoom(roomCode, room, playerId) {
  if (!room.ended) return false;
  room.departed ||= new Set();
  room.departed.add(playerId);
  if (room.departed.size === 2) {
    rooms.delete(roomCode);
    room.reviewController?.abort();
    reviewService.dispose(room.analysisSession);
  }
  return true;
}
function startRoomAnalysis(room) {
  if (room.reviewPromise) return;
  const controller = new AbortController();
  room.reviewController = controller;
  room.reviewPromise = true;
  setImmediate(() => {
    if (controller.signal.aborted) return;
    try {
      room.analysisSession ||= reviewService.createSession(room.initialFen);
      room.reviewPromise = reviewService.request(getVerifiedRoomHistory(room), {
        session: room.analysisSession, initialFen: room.initialFen, signal: controller.signal
      }).catch(error => { if (!controller.signal.aborted) console.warn('Room analysis:', error.message); });
    } catch (error) { console.warn('Room analysis:', error.message); }
  });
}
const socketEventTimes = new Map();
const addressEventLimits=new Map();
const engineQueue = [];
let engineProcess = null;
let engineReady = false;
let engineRequest = null;
let shuttingDown = false;
let engineRestartTimer = null;
let engineRestartDelayMs = 1000;

function createRoomCode() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let roomCode;
  do {
    const firstLetter = String.fromCharCode(65 + randomInt(26));
    const suffix = Array.from({ length: 9 }, () => alphabet[randomInt(alphabet.length)]).join('');
    roomCode = firstLetter + suffix;
  } while (rooms.has(roomCode));
  return roomCode;
}

function getRoomLobby(roomCode, room) {
  return {
    roomCode,
    hostConnected: Boolean(room.hostId),
    guestConnected: Boolean(room.guestId),
    started: room.started
  };
}

function allowSocketEvent(socket, eventName, cooldownMs) {
  const ip=socket.handshake?.address||socket.id, nowMs=Date.now();
  let budget=addressEventLimits.get(ip);
  if(!budget||budget.reset<=nowMs){
    for(const [key,value] of addressEventLimits)if(value.reset<=nowMs)addressEventLimits.delete(key);
    if(addressEventLimits.size>=4096&&!budget)return false;
    budget={count:0,reset:nowMs+60000};addressEventLimits.set(ip,budget);
  }
  if(++budget.count>600)return false;
  let eventTimes = socketEventTimes.get(socket.id);
  if (!eventTimes) {
    eventTimes = new Map();
    socketEventTimes.set(socket.id, eventTimes);
  }

  const now = Date.now();
  const previous = eventTimes.get(eventName) || 0;
  if (now - previous < cooldownMs) return false;
  eventTimes.set(eventName, now);
  return true;
}

function broadcastEngineStatus(message) {
  io.emit('engine-status', { ready: engineReady, message });
}

function sendEngineCommand(command) {
  if (!engineProcess || !engineProcess.stdin.writable) {
    throw new Error('Stockfish process is not available.');
  }
  engineProcess.stdin.write(`${command}\n`);
}

function rejectEngineRequests(error) {
  if (engineRequest) {
    clearTimeout(engineRequest.timeout);
    clearTimeout(engineRequest.recoveryTimeout);
    engineRequest.reject(error);
    engineRequest = null;
  }
  while (engineQueue.length > 0) {
    engineQueue.shift().reject(error);
  }
  reviewService.setPaused(false);
}

function scheduleEngineRestart() {
  if (shuttingDown || engineRestartTimer) return;

  const delay = engineRestartDelayMs;
  engineRestartDelayMs = Math.min(engineRestartDelayMs * 2, 30000);
  engineRestartTimer = setTimeout(() => {
    engineRestartTimer = null;
    startEngine();
  }, delay);
}

function failEngine(error, child = engineProcess) {
  if (child && child !== engineProcess) return;

  engineProcess = null;
  engineReady = false;
  rejectEngineRequests(error);
  broadcastEngineStatus('Stockfish is unavailable. Restart the backend to try again.');
  console.error('Stockfish process error:', error.message);
  if (child) {
    try {
      child.kill();
    } catch (killError) {
      console.warn('Could not stop the failed Stockfish process:', killError.message);
    }
  }
  scheduleEngineRestart();
}

function startEngine() {
  try {
    if (!fs.existsSync(ENGINE_PATH)) {
      throw new Error(`Stockfish engine file not found: ${ENGINE_PATH}`);
    }

    const child = spawn(process.execPath, [ENGINE_PATH], {
      cwd: path.dirname(ENGINE_PATH),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    engineProcess = child;

    const output = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    output.on('line', line => handleEngineOutput(line, child));
    child.stderr.on('data', data => {
      const message = data.toString().trim();
      if (message) console.warn(`Stockfish: ${message}`);
    });

    child.on('error', error => failEngine(error, child));
    child.on('exit', (code, signal) => {
      if (child !== engineProcess || shuttingDown) return;
      failEngine(new Error(`Stockfish exited (code ${code}, signal ${signal}).`), child);
    });

    child.stdin.on('error', error => failEngine(error, child));
    sendEngineCommand('uci');
  } catch (error) {
    failEngine(error);
  }
}

function handleEngineOutput(line, child) {
  if (child !== engineProcess) return;

  if (line === 'uciok') {
    try {
      sendEngineCommand('setoption name Threads value 1');
      sendEngineCommand('setoption name Hash value 128');
      sendEngineCommand('setoption name Skill Level value 20');
      sendEngineCommand('setoption name UCI_LimitStrength value false');
      sendEngineCommand('isready');
    } catch (error) {
      failEngine(error, child);
    }
    return;
  }

  if (line === 'readyok') {
    engineReady = true;
    engineRestartDelayMs = 1000;
    console.log("\u{1F680} Stockfish AI Engine activated and ready on the backend!");
    broadcastEngineStatus('Stockfish is ready.');
    runNextEngineRequest();
    return;
  }

  if (line.startsWith('bestmove ') && engineRequest) {
    const bestMove = line.split(/\s+/)[1];
    const request = engineRequest;
    clearTimeout(request.timeout);
    clearTimeout(request.recoveryTimeout);
    engineRequest = null;

    if (request.cancelled) {
      request.resolve(null);
    } else if (request.timedOut) {
      // The random legal fallback was already returned while Stockfish stopped.
    } else if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(bestMove)) {
      request.reject(new Error(`Stockfish returned an invalid move: ${bestMove}`));
    } else {
      request.resolve(bestMove);
    }
    runNextEngineRequest();
  }
}

function requestBestMove(fen, socketId, requestId) {
  return new Promise((resolve, reject) => {
    if (!engineProcess) {
      reject(new Error('Stockfish process is not running.'));
      return;
    }
    if (engineQueue.length >= MAX_QUEUED_REQUESTS) {
      reject(new Error('The chess engine is busy. Please try again shortly.'));
      return;
    }

    engineQueue.push({ fen, socketId, requestId, kind: 'move', resolve, reject });
    runNextEngineRequest();
  });
}

function cancelSocketRequests(socketId, requestId = null) {
  for (let index = engineQueue.length - 1; index >= 0; index--) {
    const request = engineQueue[index];
    if (request.socketId === socketId && (!requestId || request.requestId === requestId)) {
      engineQueue.splice(index, 1);
      request.resolve(null);
    }
  }

  if (engineRequest &&
      engineRequest.socketId === socketId &&
      (!requestId || engineRequest.requestId === requestId) &&
      !engineRequest.cancelled) {
    const request = engineRequest;
    request.cancelled = true;
    request.resolve(null);
    clearTimeout(request.timeout);
    request.recoveryTimeout = setTimeout(() => {
      if (engineRequest === request) failEngine(new Error('Stockfish did not acknowledge cancellation.'));
    }, ENGINE_STOP_TIMEOUT_MS);
    try {
      sendEngineCommand('stop');
    } catch (error) {
      failEngine(error);
    }
  }
}

function runNextEngineRequest() {
  reviewService.setPaused(Boolean(engineRequest || engineQueue.length));
  if (!engineReady || !engineProcess || engineRequest || engineQueue.length === 0) return;

  const request = engineQueue.shift();
  engineRequest = request;
  request.timeout = setTimeout(() => {
    if (engineRequest !== request) return;
    request.timedOut = true;
    request.reject(new Error(`Stockfish search exceeded ${ENGINE_TIMEOUT_MS}ms.`));
    try {
      sendEngineCommand('stop');
      request.recoveryTimeout = setTimeout(() => {
        if (engineRequest === request) {
          failEngine(new Error(`Stockfish did not stop within ${ENGINE_STOP_TIMEOUT_MS}ms.`));
        }
      }, ENGINE_STOP_TIMEOUT_MS);
    } catch (error) {
      failEngine(error);
    }
  }, ENGINE_TIMEOUT_MS);

  try {
    sendEngineCommand(`position fen ${request.fen}`);
    sendEngineCommand(`go depth ${request.depth || ENGINE_DEPTH}`);
  } catch (error) {
    failEngine(error);
  }
}

function isValidFen(fen) {
  if (typeof fen !== 'string' || fen.length > 100 || /[\r\n]/.test(fen)) return false;

  const fields = fen.trim().split(/\s+/);
  if (fields.length !== 6) return false;

  const ranks = fields[0].split('/');
  if (ranks.length !== 8) return false;

  let whiteKings = 0;
  let blackKings = 0;
  for (const rank of ranks) {
    let squares = 0;
    for (const token of rank) {
      if (/^[1-8]$/.test(token)) {
        squares += Number(token);
      } else if (/^[prnbqkPRNBQK]$/.test(token)) {
        squares += 1;
        if (token === 'K') whiteKings += 1;
        if (token === 'k') blackKings += 1;
      } else {
        return false;
      }
    }
    if (squares !== 8) return false;
  }

  return whiteKings === 1 &&
    blackKings === 1 &&
    /^[wb]$/.test(fields[1]) &&
    /^(?:-|K?Q?k?q?)$/.test(fields[2]) &&
    /^(?:-|[a-h][36])$/.test(fields[3]) &&
    /^\d+$/.test(fields[4]) &&
    /^[1-9]\d*$/.test(fields[5]);
}

function getLegalUciMoves(fen) {
  try {
    const game = new Chess(fen);
    return game.moves({ verbose: true }).map(move =>
      `${move.from}${move.to}${move.promotion || ''}`
    );
  } catch (error) {
    return null;
  }
}

function chooseRandomLegalUciMove(fen) {
  const moves = getLegalUciMoves(fen);
  return moves && moves.length ? moves[randomInt(moves.length)] : null;
}

startEngine();

io.on('connection', socket => {
  console.log(`User connected: ${socket.id}`);
  socket.emit('engine-status', {
    ready: engineReady,
    message: engineReady ? 'Stockfish is ready.' : 'Stockfish is starting.'
  });

  socket.data.cancelReview = registerChessSocket(socket, { allowSocketEvent, rooms, reviewService });

  socket.on('request-robot-move', payload => {
    const { fen, requestId } = payload || {};
    if (activeRoom(socket)) {
      socket.emit('robot-move-error', { requestId, message: 'Engine assistance is unavailable during multiplayer games.' });
      return;
    }
    if (typeof requestId !== 'string' || !/^[\w-]{1,80}$/.test(requestId)) {
      socket.emit('robot-move-error', {
        requestId: null,
        message: 'Invalid robot move request.'
      });
      return;
    }
    if (!allowSocketEvent(socket, 'request-robot-move', 250)) {
      socket.emit('robot-move-error', { requestId, message: 'Please wait before requesting another move.' });
      return;
    }
    if (!isValidFen(fen)) {
      socket.emit('robot-move-error', {
        requestId,
        message: 'The board position was invalid.'
      });
      return;
    }
    const legalMoves = getLegalUciMoves(fen);
    if (!legalMoves) {
      socket.emit('robot-move-error', { requestId, message: 'The board position could not be loaded.' });
      return;
    }
    if (fen.trim().split(/\s+/)[1] !== 'b') {
      socket.emit('robot-move-error', { requestId, message: 'The robot was asked to move out of turn.' });
      return;
    }
    if (legalMoves.length === 0) {
      socket.emit('robot-move-error', { requestId, message: 'No legal robot move is available.' });
      return;
    }

    requestBestMove(fen, socket.id, requestId).then(bestMove => {
      if (!socket.connected || !bestMove || activeRoom(socket)) return;
      const safeMove = legalMoves.includes(bestMove) ? bestMove : chooseRandomLegalUciMove(fen);
      if (safeMove) socket.emit('robot-move', { requestId, bestMove: safeMove });
      else socket.emit('robot-move-error', { requestId, message: 'No legal robot move is available.' });
    }).catch(() => {
      if (!socket.connected || activeRoom(socket)) return;
      const fallbackMove = chooseRandomLegalUciMove(fen);
      if (fallbackMove) {
        socket.emit('robot-move', { requestId, bestMove: fallbackMove, fallback: true });
      } else {
        socket.emit('robot-move-error', { requestId, message: 'No legal robot move is available.' });
      }
    });
  });

  socket.on('cancel-robot-move', payload => {
    const requestId = payload && payload.requestId;
    if (typeof requestId === 'string' && /^[\w-]{1,80}$/.test(requestId)) {
      cancelSocketRequests(socket.id, requestId);
    }
  });

  socket.on('create-room', callback => {
    if (!allowSocketEvent(socket, 'create-room', 1000)) {
      if (typeof callback === 'function') callback({ success: false, message: 'Please wait before creating another room.' });
      return;
    }
    if(memberRoom(socket)||rooms.size>=MAX_ROOMS){if(typeof callback==='function')callback({success:false,message:'Leave your current room or retry when capacity is available.'});return;}
    const roomCode = createRoomCode();
    const room = { touched:Date.now(), hostId: socket.id, guestId: null, started: false, ended: false, game: new Chess(), fen: 'start' };
    rooms.set(roomCode, room);
    socket.join(roomCode);
    if (typeof callback === 'function') callback({ success: true, ...getRoomLobby(roomCode, room) });
    io.to(roomCode).emit('room-lobby-update', getRoomLobby(roomCode, room));
  });

  socket.on('join-room', (payload, callback) => {
    if (!allowSocketEvent(socket, 'join-room', 500)) {
      if (typeof callback === 'function') callback({ success: false, message: 'Please wait a moment before trying again.' });
      return;
    }
    const roomCode = typeof payload?.roomCode === 'string' ? payload.roomCode.toUpperCase() : '';
    const room = rooms.get(roomCode);
    if (!/^[A-Z][A-Z0-9]{9}$/.test(roomCode)) {
      if (typeof callback === 'function') callback({ success: false, message: 'Enter a valid 10-character room code.' });
      return;
    }
    if (!room) {
      if (typeof callback === 'function') callback({ success: false, message: 'Room not found.' });
      return;
    }
    if (room.hostId === socket.id || room.guestId === socket.id) {
      if (typeof callback === 'function') callback({ success: false, message: 'You are already in this room.' });
      return;
    }
    if (room.guestId || room.started) {
      if (typeof callback === 'function') callback({ success: false, message: 'Room is full.' });
      return;
    }

    if(memberRoom(socket)){if(typeof callback==='function')callback({success:false,message:'Leave your current room first.'});return;}
    room.touched=Date.now();room.guestId = socket.id;
    socket.join(roomCode);
    const lobby = getRoomLobby(roomCode, room);
    if (typeof callback === 'function') callback({ success: true, ...lobby });
    io.to(roomCode).emit('room-lobby-update', lobby);
  });

  socket.on('start-room-match', payload => {
    if (!allowSocketEvent(socket, 'start-room-match', 500)) return;
    const roomCode = typeof payload?.roomCode === 'string' ? payload.roomCode.toUpperCase() : '';
    const room = rooms.get(roomCode);
    if (!room || room.hostId !== socket.id || !room.guestId || room.started) return;

    try{room.analysisSession ||= reviewService.createSession(room.game.fen());}catch{socket.emit('room-error',{message:'Analysis capacity reached; retry shortly.'});return;}
    room.clock=new RoomClock();room.touched=Date.now();
    room.started = true;
    room.ended = false;
    room.reviewPromise = null;
    room.reviewHistory = [];
    for (const playerId of [room.hostId, room.guestId]) {
      io.sockets.sockets.get(playerId)?.data.cancelReview?.();
      cancelSocketRequests(playerId);
    }
    io.to(roomCode).emit('room-match-start', { roomCode, fen: room.game.fen(),clock:room.clock.snapshot() });
    queueRoomAnalysis(roomCode, room);
  });

  socket.on('leave-room', payload => {
    const roomCode = typeof payload?.roomCode === 'string' ? payload.roomCode.toUpperCase() : '';
    const room = rooms.get(roomCode);
    if (!room || ![room.hostId, room.guestId].includes(socket.id)) return;

    cancelSocketRequests(socket.id);
    socket.leave(roomCode);
    if (room.ended) {
      socket.data.cancelReview?.retainRoom(roomCode, room);
      leaveFinishedRoom(roomCode, room, socket.id);
      return;
    }
    socket.data.cancelReview?.();
    room.reviewController?.abort();
    reviewService.dispose(room.analysisSession);
    room.analysisSession = null;
    if (room.hostId === socket.id) {
      io.to(roomCode).emit('room-closed', { roomCode, message: 'The host left the room.' });
      for (const id of [room.hostId,room.guestId]) io.sockets.sockets.get(id)?.leave(roomCode);
      rooms.delete(roomCode);
      return;
    }

    room.guestId = null;
    room.started = false;
    room.ended = false;
    room.game = new Chess();
    room.fen = 'start';
    io.to(roomCode).emit('room-match-ended', { roomCode, message: 'The other player left the match.' });
    io.to(roomCode).emit('room-lobby-update', getRoomLobby(roomCode, room));
  });

  socket.on('make-move', payload => {
    const roomCode = typeof payload?.roomCode === 'string' ? payload.roomCode.toUpperCase() : '';
    const room = rooms.get(roomCode);
    if (!allowSocketEvent(socket, 'make-move', 100)) {
      if (room && [room.hostId, room.guestId].includes(socket.id)) {
        socket.emit('move-rejected', { roomCode, fen: room.game.fen(), message: 'Please wait before sending another move.' });
      }
      return;
    }
    if (!room || !room.started || room.ended || ![room.hostId, room.guestId].includes(socket.id)) return;

    const receivedAt = performance.now();
    const flag=room.clock.sync(receivedAt);if(flag){endRoomOnTime(roomCode,room,flag);return;}
    room.touched=Date.now();
    const playerColor = socket.id === room.hostId ? 'w' : 'b';
    let move = null;
    try {
      if (room.game.turn() === playerColor && payload.move &&
          typeof payload.move.from === 'string' && typeof payload.move.to === 'string') {
        move = room.game.move({
          from: payload.move.from,
          to: payload.move.to,
          promotion: payload.move.promotion || 'q'
        });
      }
    } catch (error) {
      move = null;
    }

    if (!move) {
      socket.emit('move-rejected', { roomCode, fen: room.game.fen(), message: 'That move is not legal.' });
      return;
    }

    room.reviewHistory.push({ before: move.before, after: move.after, san: move.san,
      uci: `${move.from}${move.to}${move.promotion || ''}`, color: move.color });
    room.fen = room.game.fen();
    room.clock.move(room.game.turn(), receivedAt);io.to(roomCode).emit('chess:clock',{roomCode,...room.clock.snapshot()});
    socket.to(roomCode).emit('opponent-move', move);
    if (room.game.isGameOver()) {
      const checkmate = room.game.isCheckmate();
      endRoom(roomCode,room,checkmate ? 'Checkmate' : room.game.isStalemate() ? 'Stalemate' : 'Draw',
        checkmate ? (room.game.turn() === 'w' ? 'b' : 'w') : null);
    }
    queueRoomAnalysis(roomCode, room);
  });

  socket.on('chess:end-room-game', payload => {
    if (!allowSocketEvent(socket, 'chess:end-room-game', 500)) return;
    const roomCode = typeof payload?.roomCode === 'string' ? payload.roomCode.toUpperCase() : '';
    const room = rooms.get(roomCode);
    if (!room || !room.started || room.ended || ![room.hostId, room.guestId].includes(socket.id)) return;
    const playerColor = socket.id === room.hostId ? 'w' : 'b';
    const flag=room.clock?.sync();if(flag){endRoomOnTime(roomCode,room,flag);return;}
    if (payload.color !== playerColor || payload.reason!=='Resignation') return;

    room.ended = true;room.clock?.stop();room.touched=Date.now();
    startRoomAnalysis(room);
    io.to(roomCode).emit('chess:room-game-ended', {
      roomCode,
      reason: payload.reason,
      winner: playerColor === 'w' ? 'b' : 'w'
    });
  });

  socket.on('disconnect', () => {
    cancelSocketRequests(socket.id);
    socketEventTimes.delete(socket.id);
    for (const [roomCode, room] of rooms) {
      if ([room.hostId, room.guestId].includes(socket.id) && leaveFinishedRoom(roomCode, room, socket.id)) continue;
      if (room.hostId === socket.id) {
        room.reviewController?.abort();
        reviewService.dispose(room.analysisSession);
        room.analysisSession = null;
        io.to(roomCode).emit('room-closed', { roomCode, message: 'The host left the room.' });
        for (const id of [room.hostId,room.guestId]) io.sockets.sockets.get(id)?.leave(roomCode);
        rooms.delete(roomCode);
      } else if (room.guestId === socket.id) {
        room.reviewController?.abort();
        reviewService.dispose(room.analysisSession);
        room.analysisSession = null;
        const matchWasStarted = room.started;
        room.guestId = null;
        room.started = false;
        room.ended = false;
        room.game = new Chess();
        room.fen = 'start';
        if (matchWasStarted) {
          io.to(roomCode).emit('room-match-ended', { roomCode, message: 'The other player disconnected.' });
        }
        io.to(roomCode).emit('room-lobby-update', getRoomLobby(roomCode, room));
      }
    }
    console.log(`User disconnected: ${socket.id}`);
  });
});

server.on('error', error => {
  console.error(`Could not start the chess server: ${error.message}`);
  process.exitCode = 1;
  shutdown();
});

app.use((error,request,response,next)=>{if(response.headersSent)return next(error);response.status(Number.isInteger(error.status)&&error.status>=400&&error.status<500?error.status:500).type('text').send('Request could not be processed.');});

reviewReady.then(() => {
  if (!shuttingDown) server.listen(PORT, () => console.log(`Server running on port ${server.address().port}; native analysis pool ready.`));
}).catch(error => {
  console.error('Could not initialize native analysis workers: ' + error.message);
  process.exitCode = 1;
  shutdown();
});

function shutdown() {
  shuttingDown = true;clearInterval(roomTimer);
  reviewService.close();
  if (engineRestartTimer) {
    clearTimeout(engineRestartTimer);
    engineRestartTimer = null;
  }
  if (engineProcess) {
    engineProcess.kill();
    engineProcess = null;
  }
  rejectEngineRequests(new Error('Backend is shutting down.'));
  return new Promise(resolve => io.close(resolve));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { server, shutdown, app };
