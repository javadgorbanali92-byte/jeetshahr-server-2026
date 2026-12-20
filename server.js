
"use strict";

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const PORT = Number(process.env.PORT) || 3000;
const MAX_PLAYERS = 10;
const ROOM = "room1";
const SERVER_ID = "1";

const MOVE_INTERVAL_MS = 40;
const CHAT_INTERVAL_MS = 450;

const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  },
  transports: ["websocket", "polling"],
  pingInterval: 25000,
  pingTimeout: 60000,
  connectTimeout: 30000,
  maxHttpBufferSize: 1e6
});

// Only explicitly joined sockets are players.
const players = new Map();

// Prevent duplicate sessions from the same device.
const sessions = new Map();

function cleanText(value, max = 180) {
  if (typeof value !== "string") return "";

  return value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, max);
}

function validNumber(value, min, max) {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  );
}

function normalizeVehicle(value) {
  if (!value || typeof value !== "object") {
    return null;
  }

  const rot = value.rot ?? value.rotation;

  if (
    !validNumber(value.x, -10000, 10000) ||
    !validNumber(value.y, -1000, 1000) ||
    !validNumber(value.z, -10000, 10000) ||
    !validNumber(rot, -100000, 100000)
  ) {
    return null;
  }

  return {
    x: value.x,
    y: value.y,
    z: value.z,
    rot,
    type: cleanText(value.type, 16) || "car"
  };
}

function publicPlayer(p) {
  return {
    id: p.id,
    name: p.name,

    x: p.x,
    y: p.y,
    z: p.z,

    rot: p.rot,

    moving: p.moving,
    running: p.running,
    sitting: p.sitting,
    jumping: p.jumping,

    inVehicle: p.inVehicle,
    vehicle: p.vehicle,

    seq: p.seq,
    updatedAt: p.updatedAt
  };
}

function getPlayers() {
  return [...players.values()].map(publicPlayer);
}

function countPayload() {
  return {
    server: SERVER_ID,
    room: ROOM,
    count: players.size,
    playerCount: players.size,
    maxPlayers: MAX_PLAYERS,
    capacity: MAX_PLAYERS
  };
}

function sendCounts() {
  const payload = countPayload();

  io.to(ROOM).emit("server-counts", [payload]);
  io.to(ROOM).emit("server-count", payload);
}

function sendRoomState(target = null) {
  const payload = {
    server: SERVER_ID,
    room: ROOM,
    players: getPlayers(),

    count: players.size,
    playerCount: players.size,

    maxPlayers: MAX_PLAYERS,
    capacity: MAX_PLAYERS
  };

  if (target) {
    target.emit("room-state", payload);
  } else {
    io.to(ROOM).emit("room-state", payload);
  }
}

function removePlayer(socket, reason = "disconnect") {
  const player = players.get(socket.id);

  if (!player) return false;

  players.delete(socket.id);

  if (
    player.clientKey &&
    sessions.get(player.clientKey) === socket.id
  ) {
    sessions.delete(player.clientKey);
  }

  socket.data.joined = false;
  socket.leave(ROOM);

  console.log(
    `[LEAVE] ${player.name} | ${socket.id} | ${players.size}/${MAX_PLAYERS} | ${cleanText(String(reason), 40)}`
  );

  io.to(ROOM).emit("player-left", {
    id: socket.id,
    playerId: socket.id,
    name: player.name,
    reason: cleanText(String(reason), 40)
  });

  sendCounts();
  sendRoomState();

  return true;
}

// Health endpoints
app.get("/", (_req, res) => {
  res.type("text/plain").send(
    "Jeet Shahr Online Server is running."
  );
});

app.get("/health", (_req, res) => {
  res.json({
    status: "online",
    server: SERVER_ID,
    room: ROOM,
    players: players.size,
    capacity: MAX_PLAYERS,
    sockets: io.engine.clientsCount,
    playerList: getPlayers(),
    time: new Date().toISOString()
  });
});

// Socket.IO connection
io.on("connection", socket => {

  socket.data.joined = false;
  socket.data.lastMove = 0;
  socket.data.lastChat = 0;

  console.log(
    `[CONNECT] ${socket.id} | transport=${socket.conn.transport.name}`
  );

  // Join server
  socket.on("join-server", data => {

    const requested = String(
      data?.server ?? data?.room ?? SERVER_ID
    );

    if (!["1", "room1", "main", "default"].includes(requested)) {
      socket.emit("join-error", {
        message: "سرور شماره ۱ را انتخاب کن."
      });

      return;
    }

    // Prevent duplicate joins on the same socket.
    if (socket.data.joined && players.has(socket.id)) {

      socket.join(ROOM);

      socket.emit("joined-server", {
        ...countPayload(),
        id: socket.id,
        players: getPlayers()
      });

      return;
    }

    const name =
      cleanText(
        data?.name || socket.handshake.auth?.name,
        18
      ) || "بازیکن";

    const clientKey = cleanText(
      data?.clientKey ||
      socket.handshake.auth?.clientKey ||
      "",
      96
    );

    // Replace an older connection from the same device.
    if (clientKey) {

      const previousId = sessions.get(clientKey);

      if (previousId && previousId !== socket.id) {

        const previousSocket =
          io.sockets.sockets.get(previousId);

        if (previousSocket) {

          removePlayer(
            previousSocket,
            "replaced-session"
          );

          previousSocket.disconnect(true);

        } else {

          const stale = players.get(previousId);

          if (stale) {
            players.delete(previousId);

            if (stale.clientKey) {
              sessions.delete(stale.clientKey);
            }
          }
        }
      }
    }

    // Strict 10-player limit.
    if (players.size >= MAX_PLAYERS) {

      socket.emit("server-full", {
        count: players.size,
        capacity: MAX_PLAYERS,
        maxPlayers: MAX_PLAYERS
      });

      return;
    }

    const now = Date.now();

    const player = {
      id: socket.id,
      name,
      clientKey,

      x: 0,
      y: 0,
      z: 0,

      rot: 0,

      moving: false,
      running: false,
      sitting: false,
      jumping: false,

      inVehicle: false,
      vehicle: null,

      seq: 0,
      updatedAt: now
    };

    players.set(socket.id, player);

    if (clientKey) {
      sessions.set(clientKey, socket.id);
    }

    socket.data.joined = true;
    socket.join(ROOM);

    socket.emit("joined-server", {
      id: socket.id,
      ...countPayload(),
      players: getPlayers()
    });

    socket.to(ROOM).emit(
      "player-joined",
      publicPlayer(player)
    );

    sendCounts();
    sendRoomState();

    console.log(
      `[JOIN] ${name} | ${socket.id} | ${players.size}/${MAX_PLAYERS}`
    );
  });

  // Player movement synchronization
  socket.on("move", data => {

    if (!socket.data.joined) return;

    const player = players.get(socket.id);

    if (!player || !data || typeof data !== "object") {
      return;
    }

    const now = Date.now();

    if (now - socket.data.lastMove < MOVE_INTERVAL_MS) {
      return;
    }

    socket.data.lastMove = now;

    const rot = data.rot ?? data.rotation;

    if (
      !validNumber(data.x, -10000, 10000) ||
      !validNumber(data.y, -1000, 1000) ||
      !validNumber(data.z, -10000, 10000) ||
      !validNumber(rot, -100000, 100000)
    ) {
      return;
    }

    if (
      Number.isSafeInteger(data.seq) &&
      data.seq <= player.seq
    ) {
      return;
    }

    const vehicle = normalizeVehicle(data.vehicle);

    const inVehicle =
      data.inVehicle === true && !!vehicle;

    Object.assign(player, {

      x: data.x,
      y: data.y,
      z: data.z,

      rot,

      moving: data.moving === true,
      running: data.running === true,
      sitting: data.sitting === true,
      jumping: data.jumping === true,

      inVehicle: inVehicle && !!vehicle,
      vehicle,

      seq: Number.isSafeInteger(data.seq)
        ? data.seq
        : player.seq + 1,

      updatedAt: now
    });

    socket.to(ROOM).emit(
      "player-moved",
      publicPlayer(player)
    );
  });

  // Room state
  socket.on("get-room-state", () => {
    if (socket.data.joined) {
      sendRoomState(socket);
    }
  });

  socket.on("get-players", () => {
    if (socket.data.joined) {
      socket.emit("players-list", getPlayers());
    }
  });

  socket.on("get-server-counts", () => {
    socket.emit("server-counts", [countPayload()]);
  });

  // Chat
  socket.on("chat", data => {

    if (!socket.data.joined) return;

    const now = Date.now();

    if (now - socket.data.lastChat < CHAT_INTERVAL_MS) {
      return;
    }

    socket.data.lastChat = now;

    const message = cleanText(
      data?.text ?? data?.message,
      180
    );

    const player = players.get(socket.id);

    if (!message || !player) return;

    io.to(ROOM).emit("chat-message", {
      id: socket.id,
      playerId: socket.id,
      name: player.name,
      text: message,
      message,
      time: now
    });
  });

  // Leave
  socket.on("leave-server", () => {
    removePlayer(socket, "client-leave");
  });

  // Disconnect
  socket.on("disconnect", reason => {

    console.log(
      `[DISCONNECT] ${socket.id} | ${reason}`
    );

    removePlayer(socket, reason);
  });

  socket.on("error", error => {
    console.error(
      `[SOCKET-ERROR] ${socket.id}`,
      error?.message || error
    );
  });

});

// Start server
server.listen(PORT, "0.0.0.0", () => {

  console.log("==================================");
  console.log("JEET SHAHR ONLINE SERVER STARTED");
  console.log(`PORT: ${PORT}`);
  console.log(`SERVER: ${SERVER_ID}`);
  console.log(`ROOM: ${ROOM}`);
  console.log(`CAPACITY: ${MAX_PLAYERS}`);
  console.log("==================================");

});

// Graceful shutdown
function shutdown(signal) {

  console.log(`[SHUTDOWN] ${signal}`);

  io.close(() => {
    server.close(() => process.exit(0));
  });

  setTimeout(
    () => process.exit(1),
    8000
  ).unref?.();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
