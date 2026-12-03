const { DEFAULT_POSITION } = require('chess.js');
const { validateHistory } = require('../utils/stockfishReviewer');
const publicError=error=>/[A-Z]:[\\/]|\/(?:Users|home|tmp|etc|var)\/|ENOENT|EACCES|EPERM/.test(error?.message||'')?'Analysis unavailable. Retry shortly.':error?.message||'Analysis failed.';

function getVerifiedRoomHistory(room) {
  if (room.reviewHistory) return room.reviewHistory;
  return room.game.history({ verbose: true }).map(move => ({ before: move.before, after: move.after,
    san: move.san, uci: `${move.from}${move.to}${move.promotion || ''}`, color: move.color }));
}

function registerChessSocket(socket, { allowSocketEvent, rooms, reviewService }) {
  let active = null;
  let completed = null, practice = null;
  let local = null;
  const releaseLocal = () => { if (local) reviewService.dispose(local.session); local = null; };
  const cancel = () => { active?.controller.abort(); active = null; };
  const inActiveRoom = () => [...rooms.values()].some(room => room.started && !room.ended && [room.hostId, room.guestId].includes(socket.id));
  socket.on('chess:cancel-review', payload => { if (payload?.requestId === active?.requestId) cancel(); });
  socket.on('disconnect', () => { cancel(); practice?.abort(); completed = null; releaseLocal(); });
  socket.on('chess:track-game', (payload, acknowledge) => {
    if (inActiveRoom() || !allowSocketEvent(socket, 'chess:track-game', 30)) return;
    try {
      if (!/^[\w-]{1,80}$/.test(payload?.gameId || '')) throw new Error('Invalid game identifier.');
      if (!local || local.id !== payload.gameId) {
        releaseLocal();
        local = { id: payload.gameId, session: reviewService.createSession(payload.initialFen) };
      }
      reviewService.observe(local.session, payload.history, payload.initialFen);
      if (typeof acknowledge === 'function') acknowledge({ accepted: true });
    } catch (_) { if (typeof acknowledge === 'function') acknowledge({ accepted: false }); }
  });
  socket.on('chess:request-review', async (payload, acknowledge) => {
    const requestId = typeof payload?.requestId === 'string' ? payload.requestId : '';
    const respond = value => { if (typeof acknowledge === 'function') acknowledge(value); };
    const sendError = message => { socket.emit('chess:review-error', { requestId, message }); respond({ success: false, message }); };
    if (!/^[\w-]{1,80}$/.test(requestId)) return sendError('Invalid review request.');
    if (!allowSocketEvent(socket, 'chess:request-review', 1000)) return sendError('Please wait before requesting another review.');
    const roomCode = typeof payload?.roomCode === 'string' ? payload.roomCode.toUpperCase() : '';
    let history = payload?.history;
    let authorizedRoom=null;
    let session;
    let initialFen = payload?.initialFen || DEFAULT_POSITION;
    if (roomCode) {
      const room = rooms.get(roomCode);
      if (!room || ![room.hostId, room.guestId].includes(socket.id) || !room.started || !room.ended) {
        return sendError('This room does not have a completed game to review.');
      }
      // Room analysis always uses the authoritative server history, including a rejected or delayed client move.
      authorizedRoom=room;
      history = getVerifiedRoomHistory(room);
      initialFen = room.initialFen || DEFAULT_POSITION;
      try { if (reviewService.createSession) room.analysisSession ||= reviewService.createSession(initialFen); }
      catch (error) { return sendError(publicError(error)); }
      session = room.analysisSession;
    } else {
      // A room player cannot bypass the completed-game gate by omitting roomCode.
      if (inActiveRoom()) {
        return sendError('Engine analysis is only available after your multiplayer game ends.');
      }
      if (local && local.id === payload.gameId) session = local.session;
      else { try { history = validateHistory(history, initialFen); } catch (error) { return sendError(publicError(error)); } }
    }
    cancel(); practice?.abort(); completed = null;
    const request = { requestId, controller: new AbortController() }; active = request;
    respond({ success: true, accepted: true });
    try {
      const review = await reviewService.request(history, { initialFen, signal: request.controller.signal, session, mode: payload?.mode || 'standard' });
      if (active === request && !inActiveRoom() && (!roomCode || (rooms.get(roomCode)===authorizedRoom && authorizedRoom.ended && [authorizedRoom.hostId,authorizedRoom.guestId].includes(socket.id)))) {
        completed = { requestId, review, roomCode };
        socket.emit('chess:review-ready', { requestId, review });
      }
    } catch (error) {
      if (active === request && !request.controller.signal.aborted) socket.emit('chess:review-error', { requestId, message: publicError(error) });
    } finally { if (active === request) active = null; }
  });
  socket.on('chess:guru-practice', async (payload, acknowledge) => {
    const reply = result => { if (typeof acknowledge === 'function') acknowledge(result); };
    const record = completed;
    if (!record || payload?.reviewId !== record.requestId || inActiveRoom()) return reply({ success:false, message:'Practice is only available for your completed review.' });
    if (!allowSocketEvent(socket, 'chess:guru-practice', 750) || practice) return reply({ success:false, message:'Please wait for the current practice check.' });
    if (record.roomCode) {
      const room = rooms.get(record.roomCode);
      if (!room?.ended || ![room.hostId,room.guestId].includes(socket.id)) return reply({ success:false, message:'This completed room is unavailable.' });
    }
    const controller = new AbortController(); practice = controller;
    try {
      const { verifyPractice } = require('../utils/guruPractice');
      const result = await verifyPractice(reviewService, record.review, payload.index, payload.uci, controller.signal);
      if (!controller.signal.aborted && completed === record && !inActiveRoom() && (!record.roomCode || (rooms.get(record.roomCode)?.ended && [rooms.get(record.roomCode)?.hostId,rooms.get(record.roomCode)?.guestId].includes(socket.id)))) reply({ success:true, ...result });
      else reply({ success:false, message:'Practice check cancelled.' });
    } catch (error) { reply({ success:false, message:publicError(error) }); }
    finally { if (practice === controller) practice = null; }
  });
  return () => { cancel(); practice?.abort(); completed = null; releaseLocal(); };
}

module.exports = registerChessSocket;
module.exports.getVerifiedRoomHistory = getVerifiedRoomHistory;
