
const http = require('http');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3001;
const MAX_PLAYERS = 10;
const ioServer = http.createServer((req, res) => {
  res.writeHead(200);
  res.end('Jeet Shahr Online Server');
});

const io = new Server(ioServer, {
  cors: { origin: '*' }
});

const rooms = ['1', '2', '3'];
const players = new Map();

function roomList(room) {
  return [...players.values()]
    .filter(p => p.room === room)
    .map(p => ({
      id: p.id,
      socketId: p.id,
      name: p.name,
      x: p.x,
      y: p.y,
      z: p.z,
      rot: p.rot,
      moving: p.moving,
      jumping: p.jumping
    }));
}

function updateRoom(room) {
  const list = roomList(room);
  io.to(room).emit('room-state', list);
  io.to(room).emit('online-players', list);
  io.to(room).emit('players-list', list);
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

  socket.on('join-server', data => {
    const room = String(data?.server || '1');
    if (!rooms.includes(room)) return;

    leave(socket);

    if (roomList(room).length >= MAX_PLAYERS) {
      socket.emit('join-error', { message: 'Server full' });
      return;
    }

    const player = {
      id: socket.id,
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
      maxPlayers: MAX_PLAYERS,
      players: roomList(room).filter(p => p.id !== socket.id)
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

    const update = { ...p, id: socket.id, socketId: socket.id };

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

ioServer.listen(PORT, '0.0.0.0', () => {
  console.log('Jeet Shahr server running on ' + PORT);
});
