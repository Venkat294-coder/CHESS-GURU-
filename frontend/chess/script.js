const socket = io(window.CHESS_SERVER_URL || window.location.origin, {
    reconnectionAttempts: 10,
    reconnectionDelay: 500,
    reconnectionDelayMax: 3000,
    timeout: 10000
});

function emitSocket(eventName, ...args) {
    if (!socket.connected) return false;
    try {
        socket.emit(eventName, ...args);
        return true;
    } catch (error) {
        return false;
    }
}

let board = null;
let game = new Chess();
let initialGameFen = game.fen();
let liveGameId = '';
let liveGameSequence = 0;
let gameMode = '';
let currentRoomCode = '';
let onlineColor = null;
let selectedSquare = null;
let legalMoves = [];
let boardResizeObserver = null;
let boardResizeFrame = null;
let backendEngineReady = false;
let pendingRobotRequestId = null;
let robotRequestSequence = 0;
let robotRequestTimeout = null;
let robotReplyTimeout = null;
let robotReplyGeneration = 0;
let copyRoomCodeTimeout = null;
let quitConfirmOpen = false;
let pausedClockColor = null;
let pausedRobotResponse = null;
let queuedOpponentMove = null;
let pendingRobotFallbackReason = null;
let gameReview = null;
let gameEndHandled = false;
let reviewGeneration = 0;
let activeReviewRequestId = null;
let reviewCompleted = false;
let pendingReviewMode = 'standard';
let reviewReports = { standard: null, deep: null };
let reviewReportIds = { standard: null, deep: null };
let reviewStep = 0;
let reviewFocusIndex = null;
const REVIEW_CATEGORIES = ['Best', 'Excellent', 'Good', 'Inaccuracy', 'Mistake', 'Blunder'];
const boardWrapper = document.querySelector('.board-wrapper');
const boardScreen = document.getElementById('game-screen');
socket.on('chess:review-ready', payload => {
    if (payload?.requestId === activeReviewRequestId && !reviewCompleted) completeGameReview(payload.review);
});
socket.on('chess:review-error', payload => {
    if (payload?.requestId === activeReviewRequestId && !reviewCompleted) handleReviewFailure(payload.message || 'Stockfish could not review this game.');
});
const clockUi = {
    player: document.getElementById('player-clock'),
    opponent: document.getElementById('bot-clock'),
    playerBox: document.getElementById('player-clock-box'),
    opponentBox: document.getElementById('bot-clock-box')
};

window.addEventListener('resize', () => {
    queueBoardResize();
});

function queueBoardResize() {
    if (boardResizeFrame !== null) return;
    boardResizeFrame = requestAnimationFrame(() => {
        boardResizeFrame = null;
        if (!board || !boardWrapper?.closest('.screen.active')) return;
        window.MobileChess?.layout();
        board.resize();
        if (selectedSquare && !gameEndHandled) selectBoardSquare(selectedSquare);
        if (document.getElementById('review-screen').classList.contains('active')) {
            renderReviewMarks();
            window.GuruUI?.restoreHighlights();
            scrollReviewSelectionIntoView();
        }
    });
}

function observeBoardSize() {
    boardResizeObserver?.disconnect();
    boardResizeObserver = null;
    if (!board || !boardWrapper?.closest('.screen.active')) return;
    if (typeof ResizeObserver === 'function') {
        boardResizeObserver = new ResizeObserver(queueBoardResize);
        boardResizeObserver.observe(boardWrapper);
        boardResizeObserver.observe(boardWrapper.parentElement);
    }
    queueBoardResize();
}

// Clocks & Match state
let matchStarted = false;
let playerTime = 600; // 10 minutes in seconds
let botTime = 600;
let clockInterval = null;
let activeClockColor = null;
let activeClockStartedAt = null;

const CONFETTI_COLORS = ['#4ade80', '#38bdf8', '#facc15', '#f472b6', '#a78bfa', '#fb923c'];
const MOVE_SOUND_URL = '../assets/move.wav';
const moveSoundPool = Array.from({ length: 4 }, () => {
    const audio = new Audio(MOVE_SOUND_URL);
    audio.preload = 'auto';
    audio.volume = ChessAppearance.value.volume / 100;
    return audio;
});
let moveSoundIndex = 0;

function playMoveSound() {
    if (!ChessAppearance.value.sound || !ChessAppearance.value.volume) return;
    const audio = moveSoundPool[moveSoundIndex];
    moveSoundIndex = (moveSoundIndex + 1) % moveSoundPool.length;
    try {
        audio.volume = ChessAppearance.value.volume / 100;
        audio.currentTime = 0;
        const playback = audio.play();
        if (playback) playback.catch(() => {});
    } catch (error) {
        // Audio is optional; failed playback must never affect a chess move.
    }
}

function applyButtonCooldown(button, duration = 1000) {
    if (button.disabled) return false;
    button.disabled = true;
    window.setTimeout(() => { button.disabled = false; }, duration);
    return true;
}

window.addEventListener('chess:appearance', event => {
    moveSoundPool.forEach(audio => {
        audio.volume = ChessAppearance.value.volume / 100;
        audio.muted = !ChessAppearance.value.sound;
        if (audio.muted || !audio.volume) audio.pause();
    });
    if (cueAudioContext && (!ChessAppearance.value.sound || !ChessAppearance.value.volume)) cueAudioContext.suspend().catch(() => {});
    if (!board) return;
    if (['pieces', 'motion'].includes(event.detail)) {
        const position = board.fen(), orientation = board.orientation();
        board.destroy();
        board = Chessboard('board', { position, orientation, draggable: false, showNotation: true, ...ChessAppearance.boardOptions() });
        bindBoardClicks();
        observeBoardSize();
    }
    if (event.detail === 'orientation') board.orientation(ChessAppearance.orientation(gameMode === 'online' && onlineColor === 'b' ? 'black' : 'white'));
    if (gameReview && document.getElementById('review-screen').classList.contains('active')) {
        renderReviewMarks(); updateReviewReferenceDetails();
    }
    if (selectedSquare && !gameEndHandled) selectBoardSquare(selectedSquare);
    queueBoardResize();
});
window.addEventListener('chess:flip', () => {
    const current = board ? board.orientation() : ChessAppearance.orientation('white');
    ChessAppearance.update('orientation', current === 'white' ? 'black' : 'white');
    document.getElementById('studio-orientation').value = ChessAppearance.value.orientation;
});
let cueAudioContext = null;

function getCueAudioContext() {
    if (!ChessAppearance.value.sound || !ChessAppearance.value.volume) return null;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return null;
    cueAudioContext ||= new AudioContext();
    if (cueAudioContext.state === 'suspended') cueAudioContext.resume().catch(() => {});
    return cueAudioContext;
}

function playModalWhoosh() {
    const context = getCueAudioContext();
    if (!context) return;

    const duration = 0.16;
    const frameCount = Math.ceil(context.sampleRate * duration);
    const buffer = context.createBuffer(1, frameCount, context.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let index = 0; index < frameCount; index++) {
        samples[index] = (Math.random() * 2 - 1) * (1 - index / frameCount);
    }

    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    const start = context.currentTime;
    source.buffer = buffer;
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1500, start);
    filter.frequency.exponentialRampToValueAtTime(320, start + duration);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(0.045 * ChessAppearance.value.volume / 100, start + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    source.connect(filter).connect(gain).connect(context.destination);
    source.start(start);
    source.stop(start + duration);
}

function playVictoryFanfare() {
    const context = getCueAudioContext();
    if (!context) return;

    const notes = [523.25, 659.25, 783.99, 1046.5];
    const start = context.currentTime;
    notes.forEach((frequency, index) => {
        const noteStart = start + index * 0.12;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = 'triangle';
        oscillator.frequency.setValueAtTime(frequency, noteStart);
        gain.gain.setValueAtTime(0.0001, noteStart);
        gain.gain.linearRampToValueAtTime(0.045 * ChessAppearance.value.volume / 100, noteStart + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, noteStart + 0.28);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start(noteStart);
        oscillator.stop(noteStart + 0.29);
    });
}

socket.on('engine-status', status => {
    backendEngineReady = Boolean(status && status.ready);
    const startButton = document.getElementById('start-match-btn');
    if (gameMode === 'robot') startButton.disabled = false;

    if (gameMode === 'robot' && !matchStarted && startButton.style.display !== 'none') {
        document.getElementById('game-status').textContent = backendEngineReady
            ? 'Backend engine ready. Click "Start Match" when you are ready.'
            : 'The engine is unavailable. You can still play with random legal robot moves.';
    }

    if (!backendEngineReady && matchStarted && pendingRobotRequestId) {
        failRobotMove('The engine disconnected.');
    }
});

socket.on('disconnect', () => {
    backendEngineReady = false;
    if (gameEndHandled) {
        if (!reviewCompleted) handleReviewFailure('Connection lost. Reconnect and retry analysis.');
        return;
    }
    if (pendingRobotRequestId) {
        failRobotMove('Lost connection to the chess engine; the robot used a legal fallback move.');
    } else if (gameMode === 'online' && currentRoomCode) {
        stopClock();
        matchStarted = false;
        currentRoomCode = '';
        onlineColor = null;
        gameMode = '';
        clearRoomLobby();
        dismissQuitConfirmation();
        document.getElementById('room-status').textContent =
            'Connection lost. Reconnect and create or join a room again.';
        showScreen('custom-screen');
    }
});

socket.on('connect_error', () => {
    if (gameMode === 'robot' && !matchStarted) {
        document.getElementById('game-status').textContent =
            'Cannot connect to the chess engine. Robot moves will use random legal moves.';
    } else if (gameMode === 'online') {
        document.getElementById('room-status').textContent = 'Connection interrupted. Trying to reconnect…';
    }
});

socket.io.on('reconnect_failed', () => {
    backendEngineReady = false;
    if (gameMode === 'robot') {
        document.getElementById('game-status').textContent =
            'The engine could not reconnect. Robot moves will use random legal moves.';
    } else if (gameMode === 'online') {
        document.getElementById('room-status').textContent =
            'Could not reconnect. Create or join a room again when the connection returns.';
    }
});

function scheduleRobotReply(response, delay) {
    const position = game.fen(), currentGame = game, generation = robotReplyGeneration;
    clearPendingRobotRequest();
    robotReplyTimeout = window.setTimeout(() => {
        robotReplyTimeout = null;
        if (generation !== robotReplyGeneration || game !== currentGame || game.fen() !== position ||
            gameMode !== 'robot' || !matchStarted || gameEndHandled) return;
        if (quitConfirmOpen) { pausedRobotResponse = response; return; }
        handleBestMove(response.bestMove);
    }, delay);
}
socket.on('robot-move', response => {
    if (!response || response.requestId !== pendingRobotRequestId || gameEndHandled) return;
    if (quitConfirmOpen) { pausedRobotResponse = response; return; }
    scheduleRobotReply(response, 1000 + Math.random() * 500);
});

socket.on('chess:clock', payload => {
    if(gameMode!=='online'||payload?.roomCode!==currentRoomCode||!matchStarted||gameEndHandled)return;
    if(![payload.whiteMs,payload.blackMs].every(n=>Number.isFinite(n)&&n>=0&&n<=600000)||!['w','b'].includes(payload.active))return;
    playerTime=payload.whiteMs/1000;botTime=payload.blackMs/1000;
    activeClockColor=payload.active;activeClockStartedAt=performance.now();updateClockDisplay();
});
socket.on('room-error', payload => { document.getElementById('room-status').textContent=payload?.message||'Room unavailable.'; });
socket.on('room-lobby-update', renderRoomLobby);

socket.on('room-match-start', payload => {
    const { roomCode, fen } = payload || {};
    if (gameMode !== 'online' || roomCode !== currentRoomCode) return;
    cancelGameReview();
    gameEndHandled = false;
    gameReview = null;
    showScreen('game-screen');
    initChessBoard();
    board.orientation(ChessAppearance.orientation(onlineColor === 'b' ? 'black' : 'white'));
    if (fen && fen !== 'start') {
        try {
            game.load(fen);
            initialGameFen = game.fen();
        } catch (error) {
            matchStarted = false;
            currentRoomCode = '';
            gameMode = '';
            document.getElementById('room-status').textContent = 'The server sent an invalid board position. Please rejoin the room.';
            showScreen('custom-screen');
            return;
        }
    }
    configureOnlineGame();
    matchStarted = true;
    trackGameForReview();
    document.getElementById('start-match-btn').style.display = 'none';
    document.getElementById('timers-section').classList.remove('hidden');
    document.getElementById('game-status').textContent = 'Online match started!';
    if(payload.clock){playerTime=payload.clock.whiteMs/1000;botTime=payload.clock.blackMs/1000;}
    startClock('w');
});

socket.on('room-closed', payload => {
    if (gameMode !== 'online' || (payload?.roomCode && payload.roomCode !== currentRoomCode)) return;
    clearRoomLobby();
    if (gameEndHandled) { currentRoomCode = ''; return; }
    stopClock();
    matchStarted = false;
    currentRoomCode = '';
    onlineColor = null;
    gameMode = '';
    dismissQuitConfirmation();
    document.getElementById('room-status').textContent = payload?.message || 'The room was closed.';
    showScreen('custom-screen');
});

socket.on('room-match-ended', payload => {
    const { roomCode, message } = payload || {};
    if (gameMode !== 'online' || roomCode !== currentRoomCode) return;
    if (gameEndHandled) return;
    matchStarted = false;
    stopClock();
    document.getElementById('game-status').textContent = message || 'The other player left the match.';
    document.getElementById('room-status').textContent = message || 'The other player left the match.';
    showScreen('custom-screen');
});

socket.on('chess:room-game-ended', payload => {
    if (gameMode !== 'online' || payload?.roomCode !== currentRoomCode || gameEndHandled) return;
    const finalMove = queuedOpponentMove;
    queuedOpponentMove = null;
    quitConfirmOpen = false;
    if (finalMove) applyOpponentMove(finalMove);
    if (gameEndHandled) return;
    stopClock();
    matchStarted = false;
    document.getElementById('game-status').textContent = payload.reason || 'Game over';
    showEndGame(payload.winner || null, payload.reason || 'Game over');
});

socket.on('opponent-move', moveData => {
    if (gameMode !== 'online' || !matchStarted || gameEndHandled || !moveData) return;
    if (quitConfirmOpen) {
        queuedOpponentMove = moveData;
        return;
    }
    applyOpponentMove(moveData);
});

socket.on('move-rejected', payload => {
    const { roomCode, fen, message } = payload || {};
    if (gameMode !== 'online' || roomCode !== currentRoomCode || !fen || !board) return;
    try {
        game.load(fen);
    } catch (error) {
        return;
    }
    clearMoveHints();
    board.position(fen);
    document.getElementById('game-status').textContent = message || 'Move rejected. The board was resynchronized.';
});

function applyOpponentMove(moveData) {
    if (!board || gameEndHandled || !matchStarted) return;
    let move = null;
    try {
        move = game.move(moveData);
    } catch (error) {
        return;
    }
    if (!move) return;
    playMoveSound();
    clearMoveHints();
    board.position(game.fen());
    if (game.game_over()) {
        finishGame();
        return;
    }
    switchActiveClock(onlineColor);
    document.getElementById('game-status').textContent = 'Your turn!';
}

socket.on('robot-move-error', response => {
    if (!response || response.requestId !== pendingRobotRequestId) return;
    clearPendingRobotRequest();
    failRobotMove(response.message || 'The backend could not calculate a robot move.');
});

function renderRoomLobby(lobby) {
    if (gameMode !== 'online' || !currentRoomCode || !lobby || lobby.roomCode !== currentRoomCode) return;
    currentRoomCode = lobby.roomCode;
    document.getElementById('room-lobby-panel').classList.remove('hidden');
    document.getElementById('room-code-display').textContent = lobby.roomCode;
    document.getElementById('host-player-status').textContent = lobby.hostConnected ? 'Connected as White' : 'Disconnected';
    document.getElementById('guest-player-status').textContent = lobby.guestConnected ? 'Connected as Black' : 'Waiting for player...';
    document.getElementById('host-slot').classList.toggle('waiting', !lobby.hostConnected);
    document.getElementById('guest-slot').classList.toggle('filled', lobby.guestConnected);
    document.getElementById('guest-slot').classList.toggle('waiting', !lobby.guestConnected);

    const startButton = document.getElementById('start-room-match-btn');
    const ready = lobby.hostConnected && lobby.guestConnected && !lobby.started;
    startButton.hidden = !ready;
    startButton.disabled = !ready || onlineColor !== 'w';
    startButton.textContent = onlineColor === 'w' ? 'Start Match' : 'Waiting for host to start';
}

function configureOnlineGame() {
    document.getElementById('game-title').textContent = 'You vs Other';
    document.getElementById('start-match-btn').style.display = 'none';
    document.getElementById('timers-section').classList.remove('hidden');
    document.getElementById('player-clock-label').textContent = 'White';
    document.getElementById('bot-clock-label').textContent = 'Black';
}
// Screen Navigation
function showScreen(screenId) {
    if (screenId !== 'review-screen') window.GuruUI?.reset();
    document.querySelectorAll('.screen').forEach(screen => {
        screen.classList.remove('active');
        screen.hidden = true;
    });
    const target = document.getElementById(screenId);
    if (target) {
        target.hidden = false;
        target.classList.add('active');
    }
    observeBoardSize();
}

// Flow triggers
document.getElementById('mode-robot').addEventListener('click', () => {
    cancelGameReview();
    gameEndHandled = false;
    gameMode = 'robot';
    matchStarted = false;
    showScreen('game-screen');
    initChessBoard();
    resetClocks();
    
    document.getElementById('timers-section').classList.add('hidden');
    document.getElementById('start-match-btn').style.display = 'block';
    document.getElementById('start-match-btn').disabled = false;
    document.getElementById('game-status').textContent = backendEngineReady
        ? 'Backend engine ready. Click "Start Match" when you are ready.'
        : 'The engine is unavailable. You can still play with random legal robot moves.';
});

document.getElementById('mode-other').addEventListener('click', () => {
    alert("Matchmaking queueing system coming soon! Use Custom Play for now.");
});

document.getElementById('mode-custom').addEventListener('click', () => {
    showScreen('custom-screen');
});

// Start Match Button Handler
document.getElementById('start-match-btn').addEventListener('click', () => {
    if (gameMode !== 'robot' || matchStarted) return;
    matchStarted = true;
    trackGameForReview();
    document.getElementById('start-match-btn').style.display = 'none';
    document.getElementById('timers-section').classList.add('hidden');
    document.getElementById('game-status').textContent = backendEngineReady
        ? 'Match started! Your turn (White).'
        : 'Match started with random legal robot moves. Your turn (White).';
});

document.getElementById('quit-match-btn').addEventListener('click', () => {
    if (gameEndHandled) { returnToModeSelection(); return; }
    if (quitConfirmOpen) return;
    quitConfirmOpen = true;
    pausedClockColor = activeClockColor;
    stopClock();
    if (gameEndHandled) {
        quitConfirmOpen = false;
        return;
    }
    document.getElementById('quit-confirm-title').textContent = matchStarted
        ? 'Resign this match?' : 'Quit this match?';
    document.getElementById('quit-confirm-message').textContent = matchStarted
        ? 'Resigning ends the game and starts the Chess Review.'
        : 'Are you sure you want to quit the current match?';
    document.getElementById('confirm-quit-btn').textContent = matchStarted ? 'Resign' : 'Quit';
    playModalWhoosh();
    document.getElementById('quit-confirm-overlay').hidden = false;
    document.getElementById('cancel-quit-btn').focus();
});

document.getElementById('cancel-quit-btn').addEventListener('click', () => {
    if (!quitConfirmOpen || gameEndHandled) return;
    document.getElementById('quit-confirm-overlay').hidden = true;
    quitConfirmOpen = false;
    const hadQueuedOpponentMove = Boolean(queuedOpponentMove);
    if (queuedOpponentMove) {
        const moveData = queuedOpponentMove;
        queuedOpponentMove = null;
        applyOpponentMove(moveData);
    }
    if (!matchStarted) return;
    if (!hadQueuedOpponentMove && pausedClockColor !== null) startClock(pausedClockColor);
    pausedClockColor = null;
    if (pausedRobotResponse) {
        const response = pausedRobotResponse;
        pausedRobotResponse = null;
        scheduleRobotReply(response, 500);
    }
    if (pendingRobotFallbackReason) {
        const reason = pendingRobotFallbackReason;
        pendingRobotFallbackReason = null;
        failRobotMove(reason);
    }
});

document.getElementById('confirm-quit-btn').addEventListener('click', () => {
    if (!quitConfirmOpen || gameEndHandled) return;
    if (matchStarted) {
        const resigningColor = gameMode === 'online' ? onlineColor : 'w';
        if (gameMode === 'online') {
            emitSocket('chess:end-room-game', {
                roomCode: currentRoomCode,
                color: resigningColor,
                reason: 'Resignation'
            });
        }
        if (gameMode === 'online') {
            dismissQuitConfirmation();
            document.getElementById('game-status').textContent = 'Confirming resignation...';
            return;
        }
        stopEngineSearch();
        matchStarted = false;
        quitConfirmOpen = false;
        document.getElementById('quit-confirm-overlay').hidden = true;
        const winner = resigningColor === 'w' ? 'b' : 'w';
        showEndGame(winner, 'Resignation');
        return;
    }
    const roomCode = gameMode === 'online' ? currentRoomCode : '';
    if (roomCode) emitSocket('leave-room', { roomCode });
    stopEngineSearch();
    clearInterval(clockInterval);
    clockInterval = null;
    activeClockColor = null;
    activeClockStartedAt = null;
    matchStarted = false;
    gameMode = '';
    onlineColor = null;
    currentRoomCode = '';
    pausedClockColor = null;
    pausedRobotResponse = null;
    queuedOpponentMove = null;
    pendingRobotFallbackReason = null;
    quitConfirmOpen = false;
    document.getElementById('quit-confirm-overlay').hidden = true;
    document.getElementById('endgame-overlay').hidden = true;
    clearMoveHints();
    document.getElementById('start-match-btn').style.display = 'block';
    document.getElementById('timers-section').classList.add('hidden');
    resetClocks();
    showScreen('modes-screen');
});

function returnToModeSelection() {
    stopEngineSearch();
    stopClock();
    matchStarted = false;
    dismissQuitConfirmation();
    clearMoveHints();
    cancelGameReview();
    if (gameMode === 'online' && currentRoomCode) {
        emitSocket('leave-room', { roomCode: currentRoomCode });
    }
    returnBoardToGame();
    document.getElementById('endgame-overlay').hidden = true;
    document.getElementById('show-result-btn').hidden = true;
    clearRoomLobby();
    gameMode = '';
    currentRoomCode = '';
    onlineColor = null;
    gameReview = null;
    gameEndHandled = false;
    reviewGeneration += 1;
    showScreen('modes-screen');
}
document.getElementById('endgame-menu-btn').addEventListener('click', returnToModeSelection);
document.getElementById('review-back-btn').addEventListener('click', returnToModeSelection);

document.getElementById('open-review-btn').addEventListener('click', openGameReview);
document.getElementById('review-new-game-btn').addEventListener('click', startNewGame);
document.getElementById('review-first-btn').addEventListener('click', () => setReviewStep(0));
document.getElementById('review-prev-btn').addEventListener('click', () => setReviewStep(reviewStep - 1));
document.getElementById('review-next-btn').addEventListener('click', () => setReviewStep(reviewStep + 1));
document.getElementById('review-last-btn').addEventListener('click', () => setReviewStep(gameReview?.moves.length || 0));
document.addEventListener('keydown', event => {
    if (!document.getElementById('review-screen')?.classList.contains('active') || event.defaultPrevented ||
        document.querySelector('dialog[open]') || !document.getElementById('endgame-overlay').hidden ||
        event.target.closest('input,select,textarea,button,[contenteditable], [role=slider], [role=tab]')) return;
    if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setReviewStep(reviewStep - 1);
    } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setReviewStep(reviewStep + 1);
    }
});

// Custom Room Handlers
document.getElementById('create-room-btn').addEventListener('click', () => {
    const button = document.getElementById('create-room-btn');
    if (!applyButtonCooldown(button)) return;
    if (!emitSocket('create-room', response => {
        if (!response || !response.success) {
            document.getElementById('room-status').textContent = response?.message || 'Could not create the room.';
            return;
        }
        gameMode = 'online';
        onlineColor = 'w';
        resetClocks();
        currentRoomCode = response.roomCode;
        document.getElementById('room-status').textContent = 'Share this code with a friend to fill the second slot.';
        renderRoomLobby(response);
    })) document.getElementById('room-status').textContent = 'Cannot create a room while disconnected.';
});

document.getElementById('join-room-btn').addEventListener('click', () => {
    const button = document.getElementById('join-room-btn');
    if (button.disabled) return;
    const code = document.getElementById('room-code-input').value.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]{9}$/.test(code)) {
        document.getElementById('room-status').textContent = 'Enter a valid 10-character room code.';
        return;
    }
    if (!applyButtonCooldown(button)) return;

    if (!emitSocket('join-room', { roomCode: code }, response => {
        if (!response || !response.success) {
            document.getElementById('room-status').textContent = response?.message || 'Could not join the room.';
            return;
        }
        gameMode = 'online';
        onlineColor = 'b';
        resetClocks();
        currentRoomCode = code;
        document.getElementById('room-status').textContent = 'Room joined. Waiting for the host to start.';
        renderRoomLobby(response);
    })) document.getElementById('room-status').textContent = 'Cannot join a room while disconnected.';
});

document.getElementById('copy-room-code-btn').addEventListener('click', async () => {
    if (!currentRoomCode) return;
    const copyButton = document.getElementById('copy-room-code-btn');
    window.clearTimeout(copyRoomCodeTimeout);
    try {
        await navigator.clipboard.writeText(currentRoomCode);
        copyButton.textContent = 'Copied!';
        document.getElementById('room-status').textContent = 'Room code copied.';
        copyRoomCodeTimeout = window.setTimeout(() => {
            copyButton.textContent = 'Copy Code';
        }, 1500);
    } catch (error) {
        copyButton.textContent = 'Copy Code';
        document.getElementById('room-status').textContent =
            `Could not copy the room code. Share this code: ${currentRoomCode}`;
    }
});

document.getElementById('start-room-match-btn').addEventListener('click', () => {
    if (gameMode === 'online' && onlineColor === 'w' && currentRoomCode) {
        emitSocket('start-room-match', { roomCode: currentRoomCode });
    }
});
// Chess Initialization & Logic
function initChessBoard() {
    cancelGameReview();
    stopEngineSearch();
    dismissQuitConfirmation();
    window.GuruUI?.reset();
    returnBoardToGame();
    document.getElementById('endgame-overlay').hidden = true;
    document.getElementById('endgame-overlay').classList.remove('is-dismissing');
    document.getElementById('show-result-btn').hidden = true;
    reviewReports = { standard: null, deep: null };
    reviewReportIds = { standard: null, deep: null };
    resetResultAnalysis();
    if (board && typeof board.destroy === 'function') board.destroy();
    game = new Chess();
    initialGameFen = game.fen();
    liveGameId = '';
    gameReview = null;
    gameEndHandled = false;
    reviewGeneration += 1;
    selectedSquare = null;
    legalMoves = [];
    const config = {
        position: 'start',
        draggable: false,
        showNotation: true,
        ...ChessAppearance.boardOptions(),
        orientation: ChessAppearance.orientation(gameMode === 'online' && onlineColor === 'b' ? 'black' : 'white'),
    };
    board = Chessboard('board', config);

    bindBoardClicks();
    observeBoardSize();
}

function bindBoardClicks() {
    $('#board').off('click.chessMove').on('click.chessMove', '.square-55d63', handleBoardSquareClick);
    const root = document.getElementById('board');
    if (!root.dataset.accessibleSquares) {
        root.dataset.accessibleSquares = 'true';
        root.setAttribute('role', 'group');
        root.setAttribute('aria-label', 'Chessboard. Use arrow keys to navigate and Enter or Space to select a square.');
        let pending = false;
        new MutationObserver(() => {
            if (pending) return;
            pending = true;
            requestAnimationFrame(() => { pending = false; updateSquareAccessibility(); });
        }).observe(root, { childList: true, subtree: true });
        root.addEventListener('focusin', event => {
            const square = event.target.closest('.square-55d63');
            if (!square) return;
            root.dataset.focusSquare = square.dataset.square;
            root.querySelectorAll('.square-55d63').forEach(s => { s.tabIndex = s === square ? 0 : -1; });
        });
        root.addEventListener('keydown', event => {
            const square = event.target.closest('.square-55d63');
            if (!square) return;
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault(); event.stopPropagation(); square.click(); return;
            }
            const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 };
            if (!(event.key in offsets)) return;
            event.preventDefault(); event.stopPropagation();
            const squares = [...root.querySelectorAll('.square-55d63')], index = squares.indexOf(square);
            const next = index + offsets[event.key];
            if (next < 0 || next >= 64 || (Math.abs(offsets[event.key]) === 1 && Math.floor(index / 8) !== Math.floor(next / 8))) return;
            squares[next].focus();
        });
    }
    updateSquareAccessibility();
}

function updateSquareAccessibility() {
    const root = document.getElementById('board'), names = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' };
    root.querySelectorAll('.square-55d63').forEach(square => {
        const piece = square.querySelector('img[data-piece]')?.dataset.piece;
        const contents = piece ? `${piece[0] === 'w' ? 'White' : 'Black'} ${names[piece[1]]}` : 'empty';
        square.setAttribute('role', 'button');
        square.tabIndex = square.dataset.square === (root.dataset.focusSquare || 'e2') ? 0 : -1;
        square.setAttribute('aria-label', `${square.dataset.square}, ${contents}${square.classList.contains('legal-move') ? ', legal destination' : ''}`);
        square.setAttribute('aria-pressed', String(square.classList.contains('selected-square')));
        square.querySelectorAll('img').forEach(img => img.setAttribute('aria-hidden', 'true'));
    });
}

async function handleBoardSquareClick(event) {
    if (document.getElementById('promotion-picker')?.open) return;
    if (window.GuruUI?.handleSquare(event)) return;
    const squareElement = event.target.closest('.square-55d63');
    if (!squareElement || gameEndHandled || (gameMode === 'robot' && !matchStarted) || game.game_over()) return;
    if (gameMode === 'robot' && game.turn() !== 'w') return;
    if (gameMode === 'online' && (!matchStarted || game.turn() !== onlineColor)) return;

    const squareClass = Array.from(squareElement.classList)
        .find(className => /^square-[a-h][1-8]$/.test(className));
    if (!squareClass) return;

    const square = squareClass.slice('square-'.length);
    if (selectedSquare && legalMoves.some(move => move.to === square)) {
        const from = selectedSquare, before = game.fen();
        const promotion = legalMoves.some(m => m.to === square && m.promotion) ? await MobileChess.pickPromotion() : 'q';
        if (!promotion || game.fen() !== before || gameEndHandled || !matchStarted) { clearMoveHints(); return; }
        const move = game.move({ from, to: square, promotion });
        if (!move) return;

        clearMoveHints();
        handlePlayerMove();
        board.position(game.fen());
        return;
    }

    const piece = game.get(square);
    if (piece && piece.color === game.turn()) {
        selectBoardSquare(square);
    } else {
        clearMoveHints();
    }
}

function selectBoardSquare(square) {
    clearMoveHints();
    selectedSquare = square;
    legalMoves = game.moves({ square, verbose: true });

    document.querySelector(`#board .square-${square}`)?.classList.add('selected-square');
    legalMoves.forEach(move => {
        document.querySelector(`#board .square-${move.to}`)?.classList.add('legal-move');
    });
    updateSquareAccessibility();
}

function clearMoveHints() {
    selectedSquare = null;
    legalMoves = [];
    document.querySelectorAll('#board .selected-square, #board .legal-move')
        .forEach(square => square.classList.remove('selected-square', 'legal-move'));
    updateSquareAccessibility();
}

function handlePlayerMove() {
    playMoveSound();
    trackGameForReview();
    if (game.game_over()) {
        if (gameMode === 'online') emitSocket('make-move', { roomCode: currentRoomCode, move: game.history({ verbose: true }).slice(-1)[0] });
        finishGame();
        return;
    }

    if (gameMode === 'robot') {
        document.getElementById('game-status').textContent = 'Robot is thinking...';
        requestRobotMove();
    } else if (gameMode === 'online') {
        if (!switchActiveClock(onlineColor === 'w' ? 'b' : 'w')) return;
        emitSocket('make-move', { roomCode: currentRoomCode, move: game.history({ verbose: true }).at(-1) });
        document.getElementById('game-status').textContent = 'Opponent\'s turn';
    }
}

function resetClocks() {
    clearInterval(clockInterval);
    clockInterval = null;
    activeClockColor = null;
    activeClockStartedAt = null;
    matchStarted = false;
    playerTime = 600;
    botTime = 600;
    updateClockDisplay();
}

function startClock(color) {
    clearInterval(clockInterval);
    activeClockColor = color;
    activeClockStartedAt = performance.now();
    updateClockDisplay();
    clockInterval = window.setInterval(syncActiveClock, 100);
}

// Settle the running side at the transition instant, then start only the next side's clock.
function switchActiveClock(color) {
    const transitionTime = performance.now();
    if (!syncActiveClock(transitionTime)) return false;
    activeClockColor = color;
    activeClockStartedAt = transitionTime;
    updateClockDisplay();
    return true;
}

// The interval only refreshes the display; elapsed time is charged to the active side alone.
function syncActiveClock(now = performance.now()) {
    if (gameMode !== 'online') return true;
    if (!matchStarted || activeClockColor === null || activeClockStartedAt === null) return true;

    const elapsedSeconds = Math.max(0, (now - activeClockStartedAt) / 1000);
    activeClockStartedAt = now;

    if (activeClockColor === 'w') {
        playerTime = Math.max(0, playerTime - elapsedSeconds);
        if (playerTime === 0) {
            endGameByTime('b', 'Black wins on time!');
            return false;
        }
    } else {
        botTime = Math.max(0, botTime - elapsedSeconds);
        if (botTime === 0) {
            endGameByTime('w', 'White wins on time!');
            return false;
        }
    }

    updateClockDisplay();
    return true;
}

function stopClock() {
    if (matchStarted) syncActiveClock();
    clearInterval(clockInterval);
    clockInterval = null;
    activeClockColor = null;
    activeClockStartedAt = null;
    updateClockDisplay();
}

function updateClockDisplay() {
    if (clockUi.player) clockUi.player.textContent = gameMode === 'online' ? formatTime(playerTime) : 'Untimed';
    if (clockUi.opponent) clockUi.opponent.textContent = gameMode === 'online' ? formatTime(botTime) : 'Untimed';
    clockUi.playerBox?.classList.toggle('active-clock', matchStarted && activeClockColor === 'w');
    clockUi.opponentBox?.classList.toggle('active-clock', matchStarted && activeClockColor === 'b');
}

function formatTime(seconds) {
    const wholeSeconds = Math.ceil(seconds);
    const mins = Math.floor(wholeSeconds / 60);
    const secs = wholeSeconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

function endGameByTime(winner, message) {
    if (gameMode !== 'online') return;
    document.getElementById('game-status').textContent = 'Confirming the server clock…';
    // Only the server may declare a multiplayer timeout.

}

function finishGame(clockAlreadySettled = false) {
    if (!clockAlreadySettled && !syncActiveClock()) return;

    stopEngineSearch();
    matchStarted = false;
    clearInterval(clockInterval);
    clockInterval = null;
    activeClockColor = null;
    activeClockStartedAt = null;
    updateClockDisplay();

    if (gameMode === 'online') {
        document.getElementById('game-status').textContent = 'Confirming the server result...';
        return;
    }
    const checkmate = game.in_checkmate();
    const winner = checkmate ? (game.turn() === 'w' ? 'b' : 'w') : null;
    const reason = checkmate
        ? 'Checkmate'
        : game.in_stalemate()
            ? 'Stalemate'
            : game.game_over()
                ? 'Draw'
                : 'Game over';
    showEndGame(winner, reason);
}

function showEndGame(winner, reason) {
    if (gameEndHandled) return;
    stopEngineSearch();
    stopClock();
    matchStarted = false;
    dismissQuitConfirmation();
    clearMoveHints();
    document.getElementById('game-status').textContent = reason || 'Game over';
    gameEndHandled = true;
    const overlay = document.getElementById('endgame-overlay');
    const title = document.getElementById('endgame-title');
    const playerColor = gameMode === 'online' ? onlineColor : 'w';
    const playerWon = winner !== null && winner === playerColor;
    if (playerWon) playVictoryFanfare();

    title.className = 'endgame-title';
    title.textContent = winner === 'w' ? 'White wins!' : winner === 'b' ? 'Black wins!' : 'Game drawn';
    if (playerWon) createConfetti(); else clearConfetti();
    document.getElementById('endgame-reason').textContent = reason;
    document.getElementById('white-accuracy-label').textContent = 'White';
    document.getElementById('black-accuracy-label').textContent = 'Black';
    document.getElementById('show-result-btn').hidden = false;
    resetResultAnalysis();
    document.getElementById('review-error').hidden = true;
    document.getElementById('review-error').textContent = '';
    gameReview = null;
    overlay.classList.remove('is-dismissing');
    overlay.hidden = false;
    document.querySelector('.endgame-dialog').focus({ preventScroll: true });
    overlay.scrollTop = 0;
    document.querySelector('.endgame-dialog').scrollTop = 0;
    requestGameReview();
}

function buildReviewHistory() {
    const replay = new Chess(initialGameFen);
    return game.history({ verbose: true }).map(move => {
        const before = replay.fen();
        const played = replay.move({ from: move.from, to: move.to, promotion: move.promotion });
        return {
            before,
            after: replay.fen(),
            san: played.san,
            uci: `${played.from}${played.to}${played.promotion || ''}`,
            color: played.color
        };
    });
}

function trackGameForReview() {
    if (gameMode !== 'robot') return;
    liveGameId ||= `${Date.now()}-${++liveGameSequence}`;
    queueMicrotask(() => {
        if (gameMode === 'robot' && matchStarted) emitSocket('chess:track-game', {
            gameId: liveGameId, initialFen: initialGameFen, history: buildReviewHistory()
        });
    });
}

function requestGameReview(mode = 'standard') {
    cancelGameReview();
    const generation = ++reviewGeneration;
    activeReviewRequestId = String(generation);
    reviewCompleted = false;
    pendingReviewMode = mode;
    if (mode === 'deep' && gameReview) {
        document.getElementById('review-status').classList.remove('is-error');
        document.getElementById('review-status').textContent = 'Optional Deep Review running; Standard Review remains available.';
        document.getElementById('cancel-review-btn').hidden = false;
    } else resetResultAnalysis();
    updateReviewModeControls('Running Deep Review; Standard results remain available.');
    let history;
    try { history = buildReviewHistory(); }
    catch (_) { handleReviewFailure('The played moves could not be prepared for review.'); return; }
    if (!socket.connected) {
        handleReviewFailure('The game server is offline. Reconnect and retry analysis.');
        return;
    }
    socket.timeout(10000).emit('chess:request-review', {
        requestId: activeReviewRequestId, history, initialFen: initialGameFen, gameId: liveGameId, mode,
        roomCode: gameMode === 'online' ? currentRoomCode : ''
    }, (error, response) => {
        if (generation !== reviewGeneration || reviewCompleted) return;
        if (error || !response?.success) handleReviewFailure(response?.message || 'The server did not accept this review. Please retry.');
    });
}

function completeGameReview(review, generation = reviewGeneration) {
    if (generation !== reviewGeneration || !review || !Array.isArray(review.moves)) return;
    reviewCompleted = true;
    const mode = review.reviewMode || pendingReviewMode;
    reviewReports[mode] = review;
    reviewReportIds[mode] = activeReviewRequestId;
    gameReview = review;
    displayAccuracy('white', review.whiteAccuracy);
    displayAccuracy('black', review.blackAccuracy);
    document.getElementById('analysis-state').textContent = 'ANALYSIS COMPLETE';
    document.getElementById('review-status').textContent = `${review.analysed}/${review.total} half-moves analysed`;
    document.getElementById('analysis-progress').hidden = true;
    document.getElementById('cancel-review-btn').hidden = true;
    document.getElementById('review-engine-mode').textContent = review.engineMode;
    document.getElementById('open-review-btn').disabled = false;
    renderResultCounts(review.summaryCounts);
    renderGameReview();
    renderEvaluationGraph();
    updateReviewModeControls();
    if (document.getElementById('review-screen').classList.contains('active')) setReviewStep(reviewStep);
}

function handleReviewFailure(message, generation = reviewGeneration) {
    if (generation !== reviewGeneration) return;
    cancelGameReview();
    reviewCompleted = true;
    if (pendingReviewMode === 'deep' && gameReview) {
        document.getElementById('review-status').textContent = `Deep Review unavailable: ${message}. Standard Review retained.`;
        document.getElementById('cancel-review-btn').hidden = true;
        updateReviewModeControls(`Deep Review unavailable: ${message} Standard results retained. Retry when ready.`);
        return;
    }
    gameReview = null;
    resetAccuracyRings();
    document.getElementById('analysis-state').textContent = 'ANALYSIS UNAVAILABLE';
    document.getElementById('review-status').textContent = message;
    document.getElementById('review-status').classList.add('is-error');
    document.getElementById('analysis-progress').hidden = true;
    document.getElementById('cancel-review-btn').hidden = true;
    document.getElementById('retry-review-btn').hidden = false;
    document.getElementById('open-review-btn').disabled = true;
    updateReviewModeControls(message);
}

function updateReviewModeControls(message) {
    const running = pendingReviewMode === 'deep' && !reviewCompleted && Boolean(activeReviewRequestId);
    const mode = gameReview?.reviewMode || 'standard';
    document.getElementById('review-active-mode').textContent = mode === 'deep' ? 'Deep Review' : 'Standard Review';
    document.getElementById('deep-review-btn').disabled = running || !reviewReports.standard;
    document.getElementById('deep-review-btn').textContent = reviewReports.deep ? 'Show Deep Review' : 'Run Deep Review';
    document.getElementById('standard-review-btn').hidden = mode !== 'deep';
    document.getElementById('deep-cancel-btn').hidden = !running;
    if (message !== undefined) document.getElementById('deep-review-status').textContent = message;
    else document.getElementById('deep-review-status').textContent = running ? 'Deep Review running; Standard results available.' : gameReview?.engineMode || '';
}
function selectReviewMode(mode) {
    if (!reviewReports[mode]) return;
    window.GuruUI?.reset();
    gameReview = reviewReports[mode];
    displayAccuracy('white',gameReview.whiteAccuracy); displayAccuracy('black',gameReview.blackAccuracy);
    renderResultCounts(gameReview.summaryCounts);
    document.getElementById('review-engine-mode').textContent = gameReview.engineMode;
    renderGameReview(); renderEvaluationGraph(); setReviewStep(reviewStep); updateReviewModeControls();
}
document.getElementById('deep-review-btn').addEventListener('click', () => {
    if (!gameEndHandled || !reviewReports.standard || (!reviewCompleted && activeReviewRequestId)) return;
    if (reviewReports.deep) selectReviewMode('deep'); else requestGameReview('deep');
});
document.getElementById('standard-review-btn').addEventListener('click', () => selectReviewMode('standard'));
document.getElementById('deep-cancel-btn').addEventListener('click', () => handleReviewFailure('Analysis cancelled.'));
socket.on('chess:review-progress', payload => {
    if (payload?.requestId !== activeReviewRequestId || reviewCompleted || !Number.isInteger(payload.current) || !Number.isInteger(payload.total)) return;
    document.getElementById('review-status').textContent = `${payload.current}/${payload.total} positions analysed`;
    if (pendingReviewMode === 'deep') document.getElementById('deep-review-status').textContent = `Deep Review: ${payload.current}/${payload.total} positions analysed. Standard results available.`;
});

function formatEvaluation(score) {
    if (!score || !Number.isFinite(score.value)) return '—';
    if (score.type === 'mate') return `${score.value < 0 ? '-' : '+'}M${Math.abs(score.value)}`;
    const pawns = score.value / 100;
    return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
}

function renderGameReview() {
    const summaryBody = document.getElementById('review-summary-body');
    const movesList = document.getElementById('review-moves-list');
    summaryBody.replaceChildren();
    movesList.replaceChildren();
    document.getElementById('review-white-accuracy').textContent =
        `White ${formatAccuracy(gameReview?.whiteAccuracy)}`;
    document.getElementById('review-black-accuracy').textContent =
        `Black ${formatAccuracy(gameReview?.blackAccuracy)}`;
    document.getElementById('review-engine-mode').textContent = gameReview?.engineMode || 'Stockfish 19 NNUE';
    const diagnostic = document.getElementById('experimental-quality');
    const quality = gameReview?.experimentalQuality;
    diagnostic.hidden = !quality;
    diagnostic.textContent = quality ? 'Experimental evaluation-loss diagnostic (lower is better; not an accuracy percentage): ' +
        ['w','b'].map(color => {
            const side = quality.summary[color];
            return `${color === 'w' ? 'White' : 'Black'} ${side.meanCpRegret === null ? 'unavailable' : side.meanCpRegret.toFixed(1) + ' centipawns'}; ` +
                `${side.cpSamples} scored moves, ${side.mateSamples} mate moves reported separately; ${side.verifiedMoves} moves verified at the same root`;
        }).join('. ') + '. Unverified comparisons may reflect search instability.' : '';
    if (!gameReview) return;
    document.getElementById('review-error').hidden = true;

    REVIEW_CATEGORIES.forEach(category => {
        const row = document.createElement('tr');
        const label = document.createElement('th');
        label.scope = 'row';
        label.textContent = category;
        const white = document.createElement('td');
        white.textContent = String(gameReview.summaryCounts?.white?.[category] || 0);
        const black = document.createElement('td');
        black.textContent = String(gameReview.summaryCounts?.black?.[category] || 0);
        row.append(label, white, black);
        summaryBody.appendChild(row);
    });

    document.getElementById('review-white-accuracy').textContent =
        `White ${formatAccuracy(gameReview.whiteAccuracy)}`;
    document.getElementById('review-black-accuracy').textContent =
        `Black ${formatAccuracy(gameReview.blackAccuracy)}`;

    for (let index = 0; index < gameReview.moves.length; index += 2) {
        const whiteMove = gameReview.moves[index];
        const blackMove = gameReview.moves[index + 1] || null;
        const row = document.createElement('div');
        row.setAttribute('role', 'button');
        row.tabIndex = 0;
        row.className = 'review-move-row';
        row.setAttribute('aria-label', `Review move ${Math.floor(index / 2) + 1}`);
        row.dataset.startIndex = String(index);
        row.dataset.focusIndex = String(blackMove ? index + 1 : index);

        const number = document.createElement('span');
        number.className = 'review-move-number';
        number.textContent = String(Math.floor(index / 2) + 1);
        row.appendChild(number);
        row.appendChild(createMoveReviewCell(whiteMove, index));
        row.appendChild(createMoveReviewCell(blackMove, index + 1));

        const evaluations = document.createElement('span');
        evaluations.className = 'review-evaluation-pair';
        evaluations.textContent = `W ${formatEvaluation(whiteMove.evalScore)} · B ${formatEvaluation(blackMove?.evalScore)}`;
        row.appendChild(evaluations);
        row.addEventListener('click', () => setReviewStep(Number(row.dataset.focusIndex) + 1));
        row.addEventListener('keydown', event => {
            if (event.target !== row || (event.key !== 'Enter' && event.key !== ' ')) return;
            event.preventDefault();
            setReviewStep(Number(row.dataset.focusIndex) + 1);
        });
        movesList.appendChild(row);
    }

    if (!gameReview.moves.length) {
        const empty = document.createElement('p');
        empty.className = 'review-empty';
        empty.textContent = 'No moves were played in this game.';
        movesList.appendChild(empty);
    }
}

function createMoveReviewCell(move, step) {
    const cell = document.createElement('span');
    cell.className = 'review-move-cell';
    if (!move) {
        cell.textContent = '—';
        return cell;
    }
    cell.setAttribute('role', 'button');
    cell.dataset.ply = String(step);
    cell.style.setProperty('--move-color', move.badgeColor || '#60a5fa');
    cell.tabIndex = 0;
    cell.setAttribute('aria-label', `Review ${move.color === 'w' ? 'White' : 'Black'} ${move.san}, ${move.classification}`);
    cell.addEventListener('click', event => {
        event.stopPropagation();
        setReviewStep(step + 1);
    });
    cell.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        setReviewStep(step + 1);
    });

    const badge = document.createElement('span');
    badge.className = 'review-move-badge';
    badge.textContent = move.san;
    badge.style.setProperty('--badge-color', move.badgeColor || '#64748b');
    badge.title = `${move.classification}: ${formatAccuracy(move.accuracy)} move accuracy`;
    cell.appendChild(badge);
    const symbol = document.createElement('span'); symbol.className = 'review-move-symbol'; symbol.setAttribute('aria-hidden','true');
    symbol.textContent = ({Best:'\u2605',Excellent:'\u2713',Good:'\u2713',Inaccuracy:'?!',Mistake:'?',Blunder:'??'})[move.classification] || '';
    cell.appendChild(symbol);
    const category = document.createElement('small');
    category.textContent = move.classification;
    cell.appendChild(category);
    const accuracy = document.createElement('small');
    accuracy.className = 'review-move-accuracy';
    accuracy.textContent = `${formatAccuracy(move.accuracy)} accuracy`;
    cell.appendChild(accuracy);

    if (['Inaccuracy', 'Mistake', 'Blunder'].includes(move.classification)) {
        const best = document.createElement('small');
        best.className = 'review-best-san';
        best.textContent = `Best: ${move.bestMoveSan || '—'}`;
        cell.appendChild(best);
    }
    return cell;
}

function openGameReview() {
    if (boardWrapper) document.getElementById('review-board-host').appendChild(boardWrapper);
    renderGameReview();
    reviewStep = 0;
    reviewFocusIndex = null;
    showScreen('review-screen');
    if (gameReview) setReviewStep(gameReview.moves.length);
    else {
        document.getElementById('review-error').textContent = document.getElementById('review-status').textContent;
        document.getElementById('review-error').hidden = false;
        ['review-first-btn', 'review-prev-btn', 'review-next-btn', 'review-last-btn']
            .forEach(id => { document.getElementById(id).disabled = true; });
        document.getElementById('review-step-label').textContent = 'Review unavailable';
        board?.position(game.fen());
    }
    queueBoardResize();
    hideEndGame();
}

function setReviewStep(step) {
    window.GuruUI?.reset();
    if (!gameReview || !board) return;
    const history = gameReview.moves;
    reviewStep = Math.max(0, Math.min(history.length, step));
    reviewFocusIndex = reviewStep > 0 ? reviewStep - 1 : null;
    const replay = new Chess(reviewStep ? history[reviewStep - 1].fenAfter : gameReview.initialFen);
    board.orientation(ChessAppearance.orientation(gameMode === 'online' && onlineColor === 'b' ? 'black' : 'white'));
    board.position(replay.fen(), false);
    renderReviewMarks();

    if (reviewFocusIndex !== null) {
        const move = history[reviewFocusIndex];
        const alternative = move.bestMoveSan && move.bestMoveSan !== move.san
            ? ` Alternative before this move: ${move.bestMoveSan}.` : '';
        const evaluation = replay.in_checkmate() ? 'Checkmate' : move.analysis?.after?.terminal === 'draw' || replay.in_draw() ? 'Draw' : `White evaluation ${formatEvaluation(move.evalScore)}`;
        document.getElementById('review-step-details').textContent =
            `${move.player || (move.color === 'w' ? 'White' : 'Black')} ${move.moveNumber || Math.floor(reviewFocusIndex / 2) + 1}. ` +
            `${move.san} — ${move.classification}, ${formatAccuracy(move.accuracy)} accuracy, ` +
            `${evaluation}.${alternative}`;
    }
    if (reviewFocusIndex === null) document.getElementById('review-step-details').textContent = 'Starting position. Select a move to see the position after it was played.';

    const stepLabel = document.getElementById('review-step-label');
    if (reviewFocusIndex === null) stepLabel.textContent = 'Starting position';
    else {
        const move = history[reviewFocusIndex];
        const number = move.moveNumber || Math.floor(reviewFocusIndex / 2) + 1;
        stepLabel.textContent = `After ${move.color === 'w' ? 'White' : 'Black'} ${number}: ${move.san}`;
    }
    document.getElementById('review-first-btn').disabled = reviewStep === 0;
    document.getElementById('review-prev-btn').disabled = reviewStep === 0;
    document.getElementById('review-next-btn').disabled = reviewStep >= history.length;
    document.getElementById('review-last-btn').disabled = reviewStep >= history.length;
    document.querySelectorAll('.review-move-row[data-focus-index]').forEach(row => {
        row.classList.toggle('selected', reviewFocusIndex !== null &&
            reviewFocusIndex >= Number(row.dataset.startIndex) && reviewFocusIndex <= Number(row.dataset.focusIndex));
    });
    document.querySelectorAll('.review-move-cell[data-ply]').forEach(cell => {
        cell.classList.toggle('selected', reviewFocusIndex !== null && Number(cell.dataset.ply) === reviewFocusIndex);
    });
    updateReviewReferenceDetails();
    window.GuruUI?.update();
    scrollReviewSelectionIntoView();
}

function updateReviewReferenceDetails() {
    const top = board.orientation() === 'black' ? 'white' : 'black', bottom = top === 'black' ? 'white' : 'black';
    for (const [position,color] of [['top',top],['bottom',bottom]]) {
        document.getElementById(`review-${position}-player`).dataset.color = color;
        document.getElementById(`review-${position}-name`).textContent = color === 'black' ? '\u265a Black' : '\u2654 White';
        document.getElementById(`review-${position}-accuracy`).textContent = formatAccuracy(gameReview[color+'Accuracy']);
    }
    const move = reviewFocusIndex === null ? null : gameReview.moves[reviewFocusIndex];
    const color = move?.badgeColor || '#4ade80';
    for (const id of ['review-selected-san','review-selected-classification','review-selected-accuracy']) document.getElementById(id).style.color = color;
    document.getElementById('review-selected-san').textContent = move ? `${move.moveNumber}${move.color === 'b' ? '...' : '.'} ${move.san}` : 'Starting position';
    const symbol = move ? ({Best:'\u2605',Excellent:'\u2713',Good:'\u2713',Inaccuracy:'?!',Mistake:'?',Blunder:'??'})[move.classification] || '' : '';
    document.getElementById('review-selected-classification').textContent = move ? `${symbol} ${move.classification === 'Best' ? 'Best move' : move.classification}` : 'Select a move to review';
    document.getElementById('review-selected-accuracy').textContent = move ? formatAccuracy(move.accuracy) : '\u2014';
    document.getElementById('review-selected-alternative').textContent = move?.bestMoveSan && move.bestMoveSan !== move.san ? `Recommended alternative: ${move.bestMoveSan}` : '';
}

function scrollReviewSelectionIntoView() {
    const selectedRow = document.querySelector('.review-move-row.selected'), list = document.getElementById('review-moves-list');
    if (reviewFocusIndex === null) { list.scrollTop = 0; return; }
    if (selectedRow) {
        const rowRect = selectedRow.getBoundingClientRect(), listRect = list.getBoundingClientRect();
        if (rowRect.top < listRect.top) list.scrollTop += rowRect.top - listRect.top;
        else if (rowRect.bottom > listRect.bottom) list.scrollTop += rowRect.bottom - listRect.bottom;
    }
}

function addReviewSquare(square, className) {
    document.querySelector(`#board .square-${square}`)?.classList.add(className);
}

function clearReviewHighlights() {
    document.getElementById('review-arrows')?.remove();
    document.querySelectorAll('#board .review-played-square, #board .review-best-square')
        .forEach(square => square.classList.remove('review-played-square', 'review-best-square'));
}

function renderReviewMarks() {
    clearReviewHighlights();
    if (reviewFocusIndex === null || !gameReview || !document.getElementById('review-screen').classList.contains('active')) return;
    const move = gameReview.moves[reviewFocusIndex];
    const preview = window.GuruUI?.state;
    const sameMove = move.bestMove === move.uci;
    document.querySelector('.review-highlight-key').textContent = sameMove && !preview
        ? 'Green: played move and engine recommendation' : preview ? 'Green: recommended continuation' : 'Green: played move ? Purple: engine recommendation';
    const marks = preview ? (preview.mode === 'practice' && !preview.hint ? [] : [['recommended',preview.frames[preview.step + 1]?.uci,'#34d399']]) : [['played',move.uci,'#22c55e'],['best',move.bestMove,'#c084fc']];
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.id = 'review-arrows'; svg.classList.add('review-arrows'); svg.setAttribute('aria-hidden', 'true');
    document.getElementById('board').append(svg);
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    svg.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
    const defs = document.createElementNS(ns, 'defs'); svg.append(defs);
    for (const [kind,uci,color] of marks) {
        if (!uci || (kind === 'best' && uci === move.uci)) continue;
        const from = document.querySelector(`#board .square-${uci.slice(0,2)}`), to = document.querySelector(`#board .square-${uci.slice(2,4)}`);
        if (!from || !to) continue;
        const className = kind !== 'best' ? 'review-played-square' : 'review-best-square';
        from.classList.add(className); to.classList.add(className);
        const marker = document.createElementNS(ns, 'marker');
        for (const [key,value] of Object.entries({id:`review-arrow-${kind}`,viewBox:'0 0 10 10',refX:8,refY:5,markerWidth:4,markerHeight:4,orient:'auto-start-reverse'})) marker.setAttribute(key,value);
        const tip = document.createElementNS(ns, 'path'); tip.setAttribute('d','M0 0L10 5L0 10Z'); tip.setAttribute('fill',color);marker.append(tip);defs.append(marker);
        const a = from.getBoundingClientRect(), b = to.getBoundingClientRect(), line = document.createElementNS(ns,'line');
        for (const [key,value] of Object.entries({x1:a.x+a.width/2-rect.x,y1:a.y+a.height/2-rect.y,x2:b.x+b.width/2-rect.x,y2:b.y+b.height/2-rect.y,stroke:color,'stroke-width':Math.max(3,a.width*.09),'stroke-opacity':.8,'marker-end':`url(#review-arrow-${kind})`,'data-kind':kind,'data-from':uci.slice(0,2),'data-to':uci.slice(2,4)})) line.setAttribute(key,value);
        svg.append(line);
    }
}

function returnBoardToGame() {
    if (!boardWrapper) return;
    const gameContainer = document.querySelector('.game-container-flex');
    const controlPanel = document.querySelector('.game-control-panel');
    if (gameContainer && controlPanel) gameContainer.insertBefore(boardWrapper, controlPanel);
    clearReviewHighlights();
}

function startNewGame() {
    cancelGameReview();
    if (gameMode === 'robot') {
        returnBoardToGame();
        startAnotherGame();
        return;
    }
    if (gameMode === 'online' && currentRoomCode) {
        emitSocket('leave-room', { roomCode: currentRoomCode });
    }
    currentRoomCode = '';
    gameMode = '';
    onlineColor = null;
    gameReview = null;
    gameEndHandled = false;
    reviewGeneration += 1;
    returnBoardToGame();
    document.getElementById('endgame-overlay').hidden = true;
    showScreen('modes-screen');
}

function startAnotherGame() {
    cancelGameReview();
    hideEndGame();
    gameEndHandled = false;
    gameReview = null;
    reviewGeneration += 1;
    gameMode = 'robot';
    matchStarted = false;
    initChessBoard();
    resetClocks();
    document.getElementById('timers-section').classList.add('hidden');
    document.getElementById('start-match-btn').style.display = 'block';
    document.getElementById('start-match-btn').disabled = false;
    document.getElementById('game-status').textContent = backendEngineReady
        ? 'Backend engine ready. Click "Start Match" when you are ready.'
        : 'The engine is unavailable. You can still play with random legal robot moves.';
    showScreen('game-screen');
    window.requestAnimationFrame(() => board.resize());
}

function formatAccuracy(value) {
    return Number.isFinite(value) ? `${value.toFixed(1)}%` : '—';
}

function hideEndGame() {
    const overlay = document.getElementById('endgame-overlay');
    if (overlay.hidden || overlay.classList.contains('is-dismissing')) return;
    overlay.classList.add('is-dismissing');
    window.setTimeout(() => {
        if (!overlay.classList.contains('is-dismissing')) return;
        overlay.hidden = true;
        overlay.classList.remove('is-dismissing');
    }, 220);
    clearConfetti();
}

function createConfetti() {
    clearConfetti();
    const layer = document.querySelector('.confetti-layer');
    if (!layer) return;
    const fragment = document.createDocumentFragment();

    for (let index = 0; index < 48; index++) {
        const piece = document.createElement('span');
        piece.className = 'confetti-piece';
        piece.style.left = `${Math.random() * 100}%`;
        piece.style.backgroundColor = CONFETTI_COLORS[index % CONFETTI_COLORS.length];
        piece.style.setProperty('--fall-duration', `${4 + Math.random() * 3}s`);
        piece.style.setProperty('--fall-delay', `${Math.random() * 1.4}s`);
        piece.style.setProperty('--drift', `${Math.random() * 180 - 90}px`);
        piece.style.setProperty('--spin', `${Math.random() * 900 - 450}deg`);
        fragment.appendChild(piece);
    }

    layer.appendChild(fragment);
}

function clearConfetti() {
    document.querySelector('.confetti-layer')?.replaceChildren();
}

function requestRobotMove() {
    if (!matchStarted || game.game_over() || pendingRobotRequestId) return;
    if (!backendEngineReady || !socket.connected) {
        failRobotMove('The engine is unavailable.');
        return;
    }

    const requestId = `${Date.now()}-${++robotRequestSequence}`;
    pendingRobotRequestId = requestId;
    robotRequestTimeout = window.setTimeout(() => {
        if (pendingRobotRequestId !== requestId) return;
        failRobotMove('The engine timed out.');
    }, 95000);

    try {
        if (!emitSocket('request-robot-move', { requestId, fen: game.fen() })) {
            failRobotMove('The backend disconnected. A random legal move will be used.');
        }
    } catch (error) {
        failRobotMove('The robot engine request failed. A legal fallback move will be used.');
    }
}

function handleBestMove(uciMove) {
    if (gameMode !== 'robot' || gameEndHandled || !matchStarted || game.game_over()) return;
    if (!syncActiveClock()) return;
    if (game.turn() !== 'b') {
        failRobotMove('The robot move arrived out of turn. A random legal move will be used.');
        return;
    }

    const match = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uciMove || '');
    let move = null;
    if (match) {
        try {
            move = game.move({ from: match[1], to: match[2], promotion: match[3] });
        } catch (error) {
            move = null;
        }
    }
    if (!move) {
        failRobotMove('The robot returned an invalid move. A random legal move will be used.');
        return;
    }

    applyRobotMove(move);
}

function applyRobotMove(move) {
    playMoveSound();
    trackGameForReview();
    if (game.game_over()) {
        finishGame(true);
    } else {
        if (!switchActiveClock('w')) return;
        document.getElementById('game-status').textContent = 'Your turn!';
    }
    board.position(game.fen());
}

function stopEngineSearch() {
    robotReplyGeneration++;
    window.clearTimeout(robotReplyTimeout);
    robotReplyTimeout = null;
    pausedRobotResponse = null;
    if (pendingRobotRequestId && socket.connected) {
        emitSocket('cancel-robot-move', { requestId: pendingRobotRequestId });
    }
    clearPendingRobotRequest();
}

function clearPendingRobotRequest() {
    if (robotRequestTimeout !== null) {
        clearTimeout(robotRequestTimeout);
        robotRequestTimeout = null;
    }
    pendingRobotRequestId = null;
}

function failRobotMove(message) {
    stopEngineSearch();
    if (!matchStarted) return;
    if (quitConfirmOpen) {
        pendingRobotFallbackReason = message;
        return;
    }
    if (game.game_over()) {
        finishGame();
        return;
    }
    if (!syncActiveClock()) return;

    let legalMoves;
    try {
        legalMoves = game.turn() === 'b' ? game.moves({ verbose: true }) : [];
    } catch (error) {
        legalMoves = [];
    }

    if (!legalMoves.length) {
        if (game.game_over()) {
            finishGame(true);
            return;
        }
        matchStarted = false;
        clearInterval(clockInterval);
        clockInterval = null;
        activeClockColor = null;
        activeClockStartedAt = null;
        updateClockDisplay();
        document.getElementById('game-status').textContent =
            'The current position is invalid, so the match has been paused safely.';
        return;
    }

    const candidate = legalMoves[Math.floor(Math.random() * legalMoves.length)];
    let fallbackMove = null;
    try {
        fallbackMove = game.move({ from: candidate.from, to: candidate.to, promotion: candidate.promotion });
    } catch (error) {
        fallbackMove = null;
    }
    if (!fallbackMove) {
        matchStarted = false;
        stopClock();
        document.getElementById('game-status').textContent =
            'The robot could not safely continue. The match has been paused.';
        return;
    }

    applyRobotMove(fallbackMove);
    if (matchStarted) document.getElementById('game-status').textContent = `Robot used a fallback move. ${message}`;
}

function dismissQuitConfirmation() {
    quitConfirmOpen = false;
    pausedClockColor = null;
    pausedRobotResponse = null;
    queuedOpponentMove = null;
    pendingRobotFallbackReason = null;
    document.getElementById('quit-confirm-overlay').hidden = true;
    const promotion = document.getElementById('promotion-picker');
    if (promotion?.open) promotion.close('cancel');
}
function clearRoomLobby() {
    window.clearTimeout(copyRoomCodeTimeout);
    document.getElementById('room-lobby-panel').classList.add('hidden');
    document.getElementById('room-code-display').textContent = '';
    document.getElementById('host-player-status').textContent = 'Disconnected';
    document.getElementById('guest-player-status').textContent = 'Waiting for player...';
    document.getElementById('start-room-match-btn').hidden = true;
    document.getElementById('copy-room-code-btn').textContent = 'Copy Code';
}
document.getElementById('lobby-back-btn').addEventListener('click', () => {
    if (currentRoomCode) emitSocket('leave-room', { roomCode: currentRoomCode });
    clearRoomLobby(); currentRoomCode = ''; gameMode = ''; onlineColor = null;
    document.getElementById('room-status').textContent = '';
    showScreen('modes-screen');
});
