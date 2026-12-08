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
    score: room.score || 0,
    lives: room.lives ?? 3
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
  room.lives = 3;
  room.bugs = [];
  room.players.forEach(p => { p.ready = false; });
  updateGameRoom(room);
}

// Shared cooperative game world. Coordinates are normalized (0..1),
// so phones with different screen sizes see the same bugs and hits.
function spawnSharedBug(room) {
  const edge = crypto.randomInt(0, 4);
  const speed = 0.045 + Math.min(room.round || 1, 10) * 0.002;
  let x, y, vx, vy;
  if (edge === 0) { x = 0.02; y = 0.12 + Math.random() * 0.72; vx = speed; vy = (Math.random() - 0.5) * speed; }
  else if (edge === 1) { x = 0.98; y = 0.12 + Math.random() * 0.72; vx = -speed; vy = (Math.random() - 0.5) * speed; }
  else if (edge === 2) { x = 0.05 + Math.random() * 0.9; y = 0.10; vx = (Math.random() - 0.5) * speed; vy = speed; }
  else { x = 0.05 + Math.random() * 0.9; y = 0.88; vx = (Math.random() - 0.5) * speed; vy = -speed; }
  room.bugs.push({ id: crypto.randomUUID(), x, y, vx, vy, phase: Math.random() * 6, angle: Math.atan2(vy, vx) });
}

function sharedGameState(room) {
  return {
    code: room.code, round: room.round || 1, score: room.score || 0,
    lives: room.lives ?? 3, started: !!room.started,
    bugs: (room.bugs || []).map(b => ({ id: b.id, x: b.x, y: b.y, phase: b.phase, angle: b.angle })),
    players: room.players.map(p => ({ id: p.id, name: p.name }))
  };
}

function broadcastGameState(room) {
  if (room) io.to(room.code).emit('game-state', sharedGameState(room));
}

function startNextRound(room) {
  if (!room || room.players.length !== GAME_ROOM_SIZE) return;
  room.round = (room.round || 0) + 1;
  room.actionAt = 0;
  room.score = room.score || 0;
  room.lives = room.lives ?? 3;
  room.bugs = [];
  for (let i = 0; i < 5; i++) spawnSharedBug(room);
  io.to(room.code).emit('round-state', { code: room.code, round: room.round, score: room.score, lives: room.lives });
  broadcastGameState(room);
}

// Authoritative movement and spawning at 500 ms intervals.
setInterval(() => {
  const now = Date.now();
  for (const room of gameRooms.values()) {
    if (!room.started || room.players.length !== GAME_ROOM_SIZE || room.lives <= 0) continue;
    for (const bug of room.bugs) {
      bug.x += bug.vx * 0.5;
      bug.y += bug.vy * 0.5;
      bug.phase = (bug.phase || 0) + 0.6;
      if (Math.random() < 0.18) {
        bug.vx += (Math.random() - 0.5) * 0.012;
        bug.vy += (Math.random() - 0.5) * 0.012;
      }
      const speed = Math.hypot(bug.vx, bug.vy);
      const max = 0.075;
      if (speed > max) { bug.vx = bug.vx / speed * max; bug.vy = bug.vy / speed * max; }
      bug.angle = Math.atan2(bug.vy, bug.vx);
    }
    const escaped = room.bugs.filter(b => b.x < -0.035 || b.x > 1.035 || b.y < 0.045 || b.y > 0.955);
    if (escaped.length) {
      room.bugs = room.bugs.filter(b => !escaped.includes(b));
      room.lives = Math.max(0, room.lives - escaped.length);
      room.score = Math.max(0, room.score - escaped.length * 2);
      io.to(room.code).emit('game-action', { code: room.code, type: 'escape', score: room.score, lives: room.lives, by: null, at: now });
      if (room.lives <= 0) {
        room.started = false;
        io.to(room.code).emit('game-over', { code: room.code, score: room.score, lives: room.lives });
      }
    }
    if (room.bugs.length < 7 && Math.random() < 0.65) spawnSharedBug(room);
    broadcastGameState(room);
  }
}, 500);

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
      score: 0,
      lives: 3,
      bugs: [],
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
    room.lives = 3;
    room.bugs = [];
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
    const reply = (payload) => { if (typeof ack === 'function') ack(payload); };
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
      room.score = 0;
      room.lives = 3;
      room.round = 0;
      room.bugs = [];
      startNextRound(room);
      io.to(code).emit('game-start', { code, at: Date.now() + 500 });
    }
    reply({ ok: true, ready: player.ready, started: room.started });
  });

  socket.on('game-action', data => {
    const code = String(data?.code || '');
    const room = gameRooms.get(code);
    if (!room || socket.data.gameRoom !== code || !room.started || room.lives <= 0) return;
    const now = Date.now();
    if (now - (room.actionAt || 0) < 110) return;
    const x = Number(data?.x), y = Number(data?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return;
    room.actionAt = now;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    const bugIndex = room.bugs.findIndex(b => Math.hypot((b.x - x) * 0.85, b.y - y) < 0.065);
    const hit = bugIndex >= 0;
    if (hit) {
      room.bugs.splice(bugIndex, 1);
      room.score += 1;
    }
    const action = { code, type: hit ? 'hit' : 'miss', by: socket.id, name: player.name, x, y, score: room.score, lives: room.lives, at: now };
    io.to(code).emit('game-action', action);
    broadcastGameState(room);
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
