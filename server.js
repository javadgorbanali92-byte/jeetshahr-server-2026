const http = require('http');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3001;
const MAX_PLAYERS = 10;
const rooms = ['1', '2', '3'];
const players = new Map();

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    online: true,
    service: 'Jeet Shahr',
    rooms: rooms.length
  }));
});

const io = new Server(server, {
  cors: { origin: '*' }
});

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

function leave(socket) {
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

io.on('connection', socket => {
  sendCounts(socket);

  socket.on('get-server-counts', () => {
    sendCounts(socket);
  });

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

    const currentCount = roomList(room).length;
    if (currentCount >= MAX_PLAYERS) {
      socket.emit('room-full');
      socket.emit('error-message', 'این سرور پر است');
      return;
    }

    leave(socket);

    const player = {
      id: socket.id,
      socketId: socket.id,
      room,
      name: String(data?.name || 'Player').slice(0, 24),
      x: 0,
      y: 0,
      z: 0,
      rot: 0,
      moving: false,
      jumping: false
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
      if (Number.isFinite(Number(data[key]))) {
        p[key] = Number(data[key]);
      }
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

  socket.on('disconnect', () => leave(socket));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('Jeet Shahr server running on ' + PORT);
});
