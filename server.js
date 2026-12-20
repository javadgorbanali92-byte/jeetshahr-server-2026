
"use strict";

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 10;
const ROOM = "room1";
const SERVER_ID = "1";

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

const players = new Map();

function cleanText(value, max = 180) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, max);
}

function validNumber(value, min, max) {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max;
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
  const count = countPayload();
  io.emit("server-counts", [count]);
  io.emit("server-count", count);
}

function sendRoomState(target = null) {
  const data = {
    server: SERVER_ID,
    room: ROOM,
    players: getPlayers(),
    count: players.size,
    playerCount: players.size,
    maxPlayers: MAX_PLAYERS,
    capacity: MAX_PLAYERS
  };

  if (target) {
    target.emit("room-state", data);
  } else {
    io.to(ROOM).emit("room-state", data);
  }
}

function removePlayer(socket, reason) {
  const player = players.get(socket.id);
  if (!player) return;

  players.delete(socket.id);

  console.log(
    `[LEAVE] ${player.name} | ${socket.id} | ${players.size}/${MAX_PLAYERS}`
  );

  io.to(ROOM).emit("player-left", {
    id: socket.id,
    playerId: socket.id,
    name: player.name,
    reason: cleanText(String(reason || "disconnect"), 40)
  });

  sendCounts();
  sendRoomState();
}

app.get("/", (req, res) => {
  res.send("Jeet Shahr Online Server is running.");
});

app.get("/health", (req, res) => {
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

io.on("connection", socket => {
  socket.data.joined = false;
  socket.data.lastMove = 0;
  socket.data.lastChat = 0;
  socket.data.lastMoveLog = 0;
  socket.data.firstMoveLogged = false;

  console.log(
    `[CONNECT] ${socket.id} | transport=${socket.conn.transport.name}`
  );

  socket.conn.on("upgrade", transport => {
    console.log(`[UPGRADE] ${socket.id} | ${transport.name}`);
  });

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

    if (socket.data.joined && players.has(socket.id)) {
      socket.join(ROOM);
      socket.emit("joined-server", {
        id: socket.id,
        server: SERVER_ID,
        room: ROOM,
        players: getPlayers(),
        count: players.size,
        maxPlayers: MAX_PLAYERS,
        capacity: MAX_PLAYERS
      });
      return;
    }

    const name =
      cleanText(data?.name || socket.handshake.auth?.name, 18) ||
      "بازیکن";

    const clientKey = cleanText(
      data?.clientKey || socket.handshake.auth?.clientKey || "",
      96
    );

    if (clientKey) {
      for (const existing of [...players.values()]) {
        if (existing.clientKey !== clientKey || existing.id === socket.id) continue;

        const oldSocket = io.sockets.sockets.get(existing.id);

        if (oldSocket) {
          removePlayer(oldSocket, "replaced-session");
          oldSocket.data.joined = false;
          oldSocket.leave(ROOM);
          oldSocket.disconnect(true);
        } else {
          players.delete(existing.id);
        }
      }
    }

    if (players.size >= MAX_PLAYERS) {
      socket.emit("server-full", {
        count: players.size,
        capacity: MAX_PLAYERS,
        maxPlayers: MAX_PLAYERS
      });
      console.log(`[FULL] ${socket.id}`);
      return;
    }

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
      updatedAt: Date.now()
    };

    players.set(socket.id, player);
    socket.data.joined = true;
    socket.join(ROOM);

    socket.emit("joined-server", {
      id: socket.id,
      server: SERVER_ID,
      room: ROOM,
      players: getPlayers(),
      count: players.size,
      playerCount: players.size,
      maxPlayers: MAX_PLAYERS,
      capacity: MAX_PLAYERS
    });

    socket.to(ROOM).emit("player-joined", publicPlayer(player));

    sendCounts();
    sendRoomState();

    console.log(
      `[JOIN] ${name} | ${socket.id} | ${players.size}/${MAX_PLAYERS}`
    );
  });

  socket.on("move", data => {
    if (!socket.data.joined || !players.has(socket.id)) {
      return;
    }

    if (!data || typeof data !== "object") return;

    const now = Date.now();

    if (now - socket.data.lastMove < 40) return;
    socket.data.lastMove = now;

    const x = data.x;
    const y = data.y;
    const z = data.z;
    const rot = data.rot ?? data.rotation;

    if (
      !validNumber(x, -10000, 10000) ||
      !validNumber(y, -1000, 1000) ||
      !validNumber(z, -10000, 10000) ||
      !validNumber(rot, -100000, 100000)
    ) {
      if (!socket.data.invalidMoveLogged) {
        socket.data.invalidMoveLogged = true;
        console.warn(`[MOVE-INVALID] ${socket.id}`);
      }
      return;
    }

    let vehicle = null;

    if (data.vehicle && typeof data.vehicle === "object") {
      const v = data.vehicle;
      const vx = v.x;
      const vy = v.y;
      const vz = v.z;
      const vr = v.rot ?? v.rotation;

      if (
        validNumber(vx, -10000, 10000) &&
        validNumber(vy, -1000, 1000) &&
        validNumber(vz, -10000, 10000) &&
        validNumber(vr, -100000, 100000)
      ) {
        vehicle = {
          x: vx,
          y: vy,
          z: vz,
          rot: vr,
          type: cleanText(v.type, 16) || "car"
        };
      }
    }

    const player = players.get(socket.id);
    if (Number.isSafeInteger(data.seq) && data.seq <= player.seq) return;

    Object.assign(player, {
      x,
      y,
      z,
      rot,
      moving: Boolean(data.moving),
      running: Boolean(data.running),
      sitting: Boolean(data.sitting),
      jumping: Boolean(data.jumping),
      inVehicle: Boolean(data.inVehicle),
      vehicle,
      seq: Number.isSafeInteger(data.seq)
        ? data.seq
        : player.seq + 1,
      updatedAt: now
    });

    if (
      !socket.data.firstMoveLogged ||
      now - socket.data.lastMoveLog >= 5000
    ) {
      socket.data.firstMoveLogged = true;
      socket.data.lastMoveLog = now;

      console.log(
        `[MOVE-OK] ${player.name} | x=${x.toFixed(2)} z=${z.toFixed(2)}`
      );
    }

    socket.to(ROOM).emit("player-moved", publicPlayer(player));
  });

  socket.on("get-room-state", () => {
    if (!socket.data.joined) return;
    sendRoomState(socket);
  });

  socket.on("get-players", () => {
    if (!socket.data.joined) return;
    socket.emit("players-list", getPlayers());
  });

  socket.on("get-server-counts", () => {
    socket.emit("server-counts", [countPayload()]);
  });

  function handleChat(data) {
    if (!socket.data.joined) return;

    const now = Date.now();

    if (now - socket.data.lastChat < 450) return;
    socket.data.lastChat = now;

    const message = cleanText(
      data?.text ?? data?.message,
      180
    );

    if (!message) return;

    const player = players.get(socket.id);
    if (!player) return;

    const payload = {
      id: socket.id,
      playerId: socket.id,
      name: player.name,
      text: message,
      message,
      time: now
    };

    io.to(ROOM).emit("chat-message", payload);

    console.log(`[CHAT] ${player.name}: ${message}`);
  }

  socket.on("chat", handleChat);
  socket.on("chat-message", handleChat);

  socket.on("leave-server", () => {
    removePlayer(socket, "client-leave");
    socket.data.joined = false;
    socket.leave(ROOM);
  });

  socket.on("disconnect", reason => {
    console.log(`[DISCONNECT] ${socket.id} | ${reason}`);
    removePlayer(socket, reason);
  });

  socket.on("error", error => {
    console.error(
      `[SOCKET-ERROR] ${socket.id}`,
      error?.message || error
    );
  });
});

const snapshotTimer = setInterval(() => {
  if (players.size > 0) {
    sendRoomState();
  }
}, 2000);

snapshotTimer.unref?.();

server.listen(PORT, "0.0.0.0", () => {
  console.log("==================================");
  console.log("JEET SHAHR ONLINE SERVER STARTED");
  console.log(`PORT: ${PORT}`);
  console.log(`SERVER: ${SERVER_ID}`);
  console.log(`ROOM: ${ROOM}`);
  console.log(`CAPACITY: ${MAX_PLAYERS}`);
  console.log("==================================");
});

function shutdown(signal) {
  console.log(`[SHUTDOWN] ${signal}`);
  clearInterval(snapshotTimer);

  io.close(() => {
    server.close(() => process.exit(0));
  });

  setTimeout(() => process.exit(1), 8000).unref?.();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
