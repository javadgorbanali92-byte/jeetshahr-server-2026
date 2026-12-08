const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');

const PORT = process.env.PORT || 3001;

// Jeet Shahr legacy multiplayer: kept compatible.
const MAX_PLAYERS = 10;
const rooms = ['1', '2', '3'];
const players = new Map();

// Sosk Kosh two-player rooms are kept separate from Jeet Shahr rooms.
const gameRooms = new Map();
const GAME_ROOM_SIZE = 2;

const server = http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(JSON.stringify({
    online: true,
    service: 'Jeet Shahr + Sosk Kosh',
    jeetShahrRooms: rooms.length,
    soskKoshRooms: gameRooms.size
  }));
});

const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

// ---------------- Jeet Shahr legacy functions/events ----------------
function roomList(room) {
  return [...players.values()]
    .filter(p => p.room === room)
    .map(p => ({ ...p }));
}

function counts() {
  return rooms.map(room => ({
    server: Number(room),
    count: roomList(room).length,
    maxPlayers: MAX_PLAYERS
  }));
}

function sendCounts(target = io) {
  target.emit('server-counts', counts());
}

function updateRoom(room) {
  const list = roomList(room);
  const state = {
    server: Number(room),
    players: list,
    count: list.length,
    maxPlayers: MAX_PLAYERS
  };
  io.to(room).emit('room-state', state);
  io.to(room).emit('online-players', state);
  io.to(room).emit('players-list', state);
  sendCounts();
}

function leaveJeetRoom(socket) {
  const p = players.get(socket.id);
  if (!p) return;

  players.delete(socket.id);
  socket.to(p.room).emit('player-left', {
    id: socket.id,
    socketId: socket.id
  });
  socket.leave(p.room);
  updateRoom(p.room);
}

// ---------------- Sosk Kosh room functions/events ----------------
function makeGameCode() {
  let code;
  do {
    code = String(crypto.randomInt(100000, 1000000));
  } while (gameRooms.has(code));
  return code;
}

function publicGameRoom(room) {
  return {
    mode: 'sosk-kosh',
    code: room.code,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      ready: p.ready
    })),
    maxPlayers: GAME_ROOM_SIZE,
    started: room.started,
    score: room.score
  };
}

function updateGameRoom(room) {
  if (!room) return;
  io.to(room.code).emit('room-state', publicGameRoom(room));
}

function leaveGameRoom(socket) {
  const code = socket.data.gameRoom;
  if (!code) return;

  const room = gameRooms.get(code);
  socket.data.gameRoom = null;
  socket.leave(code);

  if (!room) return;

  room.players = room.players.filter(p => p.id !== socket.id);
  io.to(code).emit('player-left', { id: socket.id, socketId: socket.id, code });

  if (room.players.length === 0) {
    gameRooms.delete(code);
    return;
  }

  room.started = false;
  room.score = 0;
  room.players.forEach(p => { p.ready = false; });
  updateGameRoom(room);
}


function startNextRound(room) {
  if (!room || room.players.length !== GAME_ROOM_SIZE) return;
  room.round = (room.round || 0) + 1;
  const shuffled = [...room.players].sort(() => Math.random() - 0.5);
  room.roles = { [shuffled[0].id]: 'bug', [shuffled[1].id]: 'hunter' };
  room.actionAt = Date.now();
  io.to(room.code).emit('round-state', {
    code: room.code,
    round: room.round,
    roles: room.roles,
    scores: room.scores
  });
}

io.on('connection', socket => {
  socket.data.gameRoom = null;
  sendCounts(socket);

  // Jeet Shahr events (unchanged).
  socket.on('get-server-counts', () => sendCounts(socket));

  socket.on('get-room-state', data => {
    const room = String(data?.server || '1');
    if (!rooms.includes(room)) return;
    const list = roomList(room);
    socket.emit('room-state', {
      server: Number(room),
      players: list,
      count: list.length,
      maxPlayers: MAX_PLAYERS
    });
  });

  socket.on('join-server', data => {
    const room = String(data?.server || '1');
    if (!rooms.includes(room)) return;

    if (players.get(socket.id)?.room === room) {
      socket.emit('welcome', {
        id: socket.id,
        socketId: socket.id,
        server: room,
        room,
        players: roomList(room).filter(p => p.id !== socket.id),
        maxPlayers: MAX_PLAYERS
      });
      return;
    }

    if (roomList(room).length >= MAX_PLAYERS) {
      socket.emit('room-full');
      socket.emit('error-message', 'این سرور پر است');
      return;
    }

    leaveJeetRoom(socket);

    const player = {
      id: socket.id,
      socketId: socket.id,
      room,
      name: String(data?.name || 'Player').slice(0, 24),
      x: 0, y: 0, z: 0, rot: 0,
      moving: false, jumping: false
    };

    players.set(socket.id, player);
    socket.join(room);

    socket.emit('welcome', {
      id: socket.id,
      socketId: socket.id,
      server: room,
      room,
      players: roomList(room).filter(p => p.id !== socket.id),
      maxPlayers: MAX_PLAYERS
    });

    socket.to(room).emit('player-joined', player);
    updateRoom(room);
  });

  socket.on('move', data => {
    const p = players.get(socket.id);
    if (!p || !data) return;

    ['x', 'y', 'z', 'rot'].forEach(key => {
      if (Number.isFinite(Number(data[key]))) p[key] = Number(data[key]);
    });
    p.moving = !!data.moving;
    p.jumping = !!data.jumping;

    const update = { ...p };
    socket.to(p.room).emit('player-moved', update);
    socket.to(p.room).emit('player-update', update);
    socket.to(p.room).emit('player-state', update);
  });

  socket.on('chat', data => {
    const p = players.get(socket.id);
    if (!p) return;
    const message = String(data?.text || '').trim().slice(0, 500);
    if (!message) return;
    io.to(p.room).emit('chat-message', {
      id: socket.id,
      name: p.name,
      text: message,
      message,
      time: Date.now()
    });
  });

  // Sosk Kosh: create a private six-digit room.
  socket.on('create-room', (data, callback) => {
    leaveGameRoom(socket);
    const code = makeGameCode();
    const room = {
      code,
      players: [{
        id: socket.id,
        name: String(data?.name || 'بازیکن ۱').slice(0, 18),
        ready: false
      }],
      hostId: socket.id,
      started: false,
      round: 0,
      scores: {},
      roles: {},
      actionAt: 0
    };
    gameRooms.set(code, room);
    socket.data.gameRoom = code;
    socket.join(code);
    if (typeof callback === 'function') callback({ ok: true, code });
    updateGameRoom(room);
  });

  // Sosk Kosh: join an existing room by code.
  socket.on('join-room', (data, callback) => {
    const code = String(data?.code || '').replace(/\D/g, '').slice(0, 6);
    const room = gameRooms.get(code);

    if (!/^\d{6}$/.test(code) || !room) {
      if (typeof callback === 'function') callback({ ok: false, error: 'این کد اتاق پیدا نشد.' });
      socket.emit('room-error', 'این کد اتاق پیدا نشد.');
      return;
    }
    if (room.players.length >= GAME_ROOM_SIZE) {
      if (typeof callback === 'function') callback({ ok: false, error: 'این اتاق دو بازیکن دارد.' });
      socket.emit('room-error', 'این اتاق دو بازیکن دارد.');
      return;
    }

    leaveGameRoom(socket);
    room.players.push({
      id: socket.id,
      name: String(data?.name || 'بازیکن ۲').slice(0, 18),
      ready: false
    });
    room.started = false;
    room.score = 0;
    socket.data.gameRoom = code;
    socket.join(code);

    if (typeof callback === 'function') callback({ ok: true, code });
    updateGameRoom(room);
  });

  socket.on('get-game-room-state', data => {
    const code = String(data?.code || '');
    const room = gameRooms.get(code);
    if (room && socket.data.gameRoom === code) {
      socket.emit('room-state', publicGameRoom(room));
    }
  });

  // Sosk Kosh: both players must be in the room and ready.
  socket.on('set-ready', (data, ack) => {
    const reply = (payload) => {
      const result = { ...payload, requestId: data?.requestId || null };
      if (typeof ack === 'function') ack(result);
      socket.emit('ready-result', result); // fallback confirmation for clients that miss the Socket.IO ack
    };
    const code = String(data?.code || '');
    const room = gameRooms.get(code);
    if (!room || socket.data.gameRoom !== code) {
      reply({ ok: false, error: 'اتاق پیدا نشد؛ دوباره وارد اتاق شو.' });
      return;
    }
    if (room.started) {
      reply({ ok: false, started: true, error: 'بازی قبلاً شروع شده است.' });
      return;
    }
    const player = room.players.find(p => p.id === socket.id);
    if (!player) {
      reply({ ok: false, error: 'بازیکن در این اتاق ثبت نشده؛ دوباره وارد شو.' });
      return;
    }

    // Confirm readiness only after the server has updated the authoritative room state.
    player.ready = !!data?.ready;
    updateGameRoom(room);

    const bothReady = room.players.length === GAME_ROOM_SIZE && room.players.every(p => p.ready);
    if (bothReady) {
      room.started = true;
      room.scores = Object.fromEntries(room.players.map(p => [p.id, 0]));
      room.round = 0;
      startNextRound(room);
      io.to(code).emit('game-start', { code, at: Date.now() + 900 });
    }
    reply({ ok: true, ready: player.ready, started: room.started });
  });

  socket.on('game-action', data => {
    const code = String(data?.code || '');
    const room = gameRooms.get(code);
    if (!room || socket.data.gameRoom !== code || !room.started) return;
    if (room.roles?.[socket.id] !== 'hunter') return;
    const now = Date.now();
    if (now - (room.actionAt || 0) < 220) return;
    const type = data?.type;
    if (type !== 'hit' && type !== 'miss') return;
    room.actionAt = now;
    const hunter = socket.id;
    const bugPlayer = room.players.find(p => room.roles[p.id] === 'bug');
    if (!bugPlayer) return;
    if (type === 'miss') {
      room.scores[bugPlayer.id] = (room.scores[bugPlayer.id] || 0) + 1;
      io.to(code).emit('game-action', {
        code, type: 'miss', by: hunter, scores: room.scores,
        round: room.round, at: now
      });
      return;
    }
    room.scores[hunter] = (room.scores[hunter] || 0) + 1;
    room.scores[bugPlayer.id] = Math.max(0, (room.scores[bugPlayer.id] || 0) - 1);
    io.to(code).emit('game-action', {
      code, type: 'hit', by: hunter, scores: room.scores,
      round: room.round, at: now
    });
    setTimeout(() => {
      const current = gameRooms.get(code);
      if (current && current.started && current.players.length === GAME_ROOM_SIZE) startNextRound(current);
    }, 1400);
  });

  socket.on('leave-room', () => leaveGameRoom(socket));

  socket.on('disconnect', () => {
    leaveJeetRoom(socket);
    leaveGameRoom(socket);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('Jeet Shahr + Sosk Kosh server running on ' + PORT);
});
