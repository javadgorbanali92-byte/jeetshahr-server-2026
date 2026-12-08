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
    hostId: room.hostId,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      ready: p.ready
    })),
    maxPlayers: GAME_ROOM_SIZE,
    started: room.started,
    score: room.score, lives: room.lives || 3, round: room.round || 1
  };
}

function updateGameRoom(room) {
  if (!room) return;
  const state = publicGameRoom(room);
  // Broadcast to the Socket.IO room and directly to each member. The direct
  // delivery also refreshes the host if a room broadcast was missed.
  io.to(room.code).emit('room-state', state);
  for (const player of room.players) {
    io.to(player.id).emit('room-state', state);
  }
}
function publicGameState(room) {
  return {code:room.code,score:room.score,lives:room.lives,round:room.round,
    bugs:room.bugs.map(b=>({id:b.id,x:b.x,y:b.y,angle:b.angle,phase:b.phase}))};
}
function spawnSharedBug(room) {
  const edge=crypto.randomInt(0,4), pad=.08; let x,y,vx,vy;
  if(edge===0){x=pad;y=.16+Math.random()*.68;vx=.13+Math.random()*.035;vy=(Math.random()-.5)*.11;}
  else if(edge===1){x=1-pad;y=.16+Math.random()*.68;vx=-(.13+Math.random()*.035);vy=(Math.random()-.5)*.11;}
  else if(edge===2){x=.08+Math.random()*.84;y=.16;vx=(Math.random()-.5)*.11;vy=.13+Math.random()*.035;}
  else{x=.08+Math.random()*.84;y=.86;vx=(Math.random()-.5)*.11;vy=-(.13+Math.random()*.035);}
  room.bugs.push({id:crypto.randomBytes(5).toString('hex'),x,y,vx,vy,angle:Math.atan2(vy,vx),phase:Math.random()*6});
}
function broadcastGameState(room){io.to(room.code).emit('game-state',publicGameState(room));}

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
  room.score = 0; room.lives = 3; room.bugs = [];
  room.players.forEach(p => { p.ready = false; });
  updateGameRoom(room);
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
      actionAt: 0, score: 0, lives: 3, bugs: [], lastSpawnAt: 0, round: 0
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
    room.score = 0; room.lives = 3; room.bugs = [];
    socket.data.gameRoom = code;
    socket.join(code);

    if (typeof callback === 'function') callback({ ok: true, code });
    updateGameRoom(room);
  });

  socket.on('get-game-room-state', data => {
    const code = String(data?.code || '');
    const room = gameRooms.get(code);
    if (room && socket.data.gameRoom === code && room.players.some(p => p.id === socket.id)) {
      socket.emit('room-state', publicGameRoom(room));
    }
  });

  // Sosk Kosh readiness: server-authoritative, one request -> one response.
  socket.on('set-ready', (data = {}, ack) => {
    const code = String(data.code || '');
    const requestId = String(data.requestId || '');
    const reply = (payload) => {
      const result = { ...payload, code, requestId };
      if (typeof ack === 'function') ack(result);
      socket.emit('ready-result', result);
    };

    const room = gameRooms.get(code);
    if (!room || socket.data.gameRoom !== code) {
      reply({ ok: false, error: 'اتاق پیدا نشد؛ دوباره وارد اتاق شو.' });
      return;
    }
    const player = room.players.find(p => p.id === socket.id);
    if (!player) {
      reply({ ok: false, error: 'بازیکن در این اتاق ثبت نشده؛ دوباره وارد شو.' });
      return;
    }
    if (room.started) {
      reply({ ok: false, started: true, error: 'بازی قبلاً شروع شده است.' });
      return;
    }

    // Accept only an explicit boolean; never toggle on the server.
    if (typeof data.ready !== 'boolean') {
      reply({ ok: false, error: 'وضعیت آمادگی نامعتبر است.' });
      return;
    }
    player.ready = data.ready;

    const bothReady = room.players.length === GAME_ROOM_SIZE &&
      room.players.every(p => p.ready === true);

    if (bothReady) {
      room.started = true;
      room.score = 0;
      room.lives = 3;
      room.round = (room.round || 0) + 1;
      room.bugs = [];
      for (let i = 0; i < 5; i++) spawnSharedBug(room);
      room.lastSpawnAt = Date.now();
      room.lastTickAt = Date.now();
      io.to(code).emit('game-start', { code, at: Date.now() + 450 });
      io.to(code).emit('round-state', {
        code, round: room.round, score: room.score, lives: room.lives
      });
      broadcastGameState(room);
    }

    updateGameRoom(room);
    reply({ ok: true, ready: player.ready, started: room.started,
      playersReady: room.players.filter(p => p.ready).length,
      playersTotal: room.players.length });
  });

  socket.on('game-action', data => {
    const code=String(data?.code||'');
    const room=gameRooms.get(code);
    if(!room || socket.data.gameRoom!==code || !room.started || data?.type!=='tap') return;
    const x=Number(data.x), y=Number(data.y);
    if(!Number.isFinite(x)||!Number.isFinite(y)) return;
    const nx=Math.max(0,Math.min(1,x)), ny=Math.max(0,Math.min(1,y));
    let idx=-1;
    for(let i=0;i<room.bugs.length;i++) if(Math.hypot(room.bugs[i].x-nx,room.bugs[i].y-ny)<.06){idx=i;break;}
    let type='miss';
    if(idx>=0){room.bugs.splice(idx,1);room.score+=1;type='hit';}
    io.to(code).emit('game-action',{code,type,by:socket.id,x:nx,y:ny,score:room.score,lives:room.lives,at:Date.now()});
    broadcastGameState(room);
  });

  socket.on('leave-room', () => leaveGameRoom(socket));

  socket.on('disconnect', () => {
    leaveJeetRoom(socket);
    leaveGameRoom(socket);
  });
});

// Authoritative shared bug simulation; both clients receive the same state.
setInterval(()=>{
  const now=Date.now();
  for(const room of gameRooms.values()){
    if(!room.started) continue;
    const dt=Math.min(.15,Math.max(.02,(now-(room.lastTickAt||now))/1000)); room.lastTickAt=now;
    for(const b of room.bugs){b.x+=b.vx*dt;b.y+=b.vy*dt;b.phase+=dt*5;b.angle=Math.atan2(b.vy,b.vx);}
    const escaped=room.bugs.filter(b=>b.x<-.025||b.x>1.025||b.y<.10||b.y>.92);
    if(escaped.length){room.bugs=room.bugs.filter(b=>!escaped.includes(b));room.lives=Math.max(0,room.lives-escaped.length);io.to(room.code).emit('game-action',{code:room.code,type:'escape',score:room.score,lives:room.lives,at:now});}
    if(now-(room.lastSpawnAt||0)>1050&&room.bugs.length<8&&room.lives>0){spawnSharedBug(room);room.lastSpawnAt=now;}
    if(room.lives<=0){room.started=false;io.to(room.code).emit('game-over',{code:room.code,score:room.score,lives:room.lives});}
    broadcastGameState(room);
  }
},100);

server.listen(PORT, '0.0.0.0', () => {
  console.log('Jeet Shahr + Sosk Kosh server running on ' + PORT);
});
