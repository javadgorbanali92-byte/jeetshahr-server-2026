
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: "*" },
  pingInterval: 25000,
  pingTimeout: 60000
});

const MAX_PLAYERS = 10;
const players = new Map();

app.get("/", (req, res) => {
  res.json({
    online: true,
    game: "3D Multiplayer",
    players: players.size,
    capacity: MAX_PLAYERS
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

io.on("connection", (socket) => {
  if (players.size >= MAX_PLAYERS) {
    socket.emit("server-full");
    socket.disconnect(true);
    return;
  }

  const player = {
    id: socket.id,
    name: "Player",
    x: 0,
    y: 0,
    z: 0,
    rotation: 0,
    animation: "idle"
  };

  players.set(socket.id, player);

  socket.emit("welcome", {
    id: socket.id,
    players: Array.from(players.values())
  });

  socket.broadcast.emit("player-joined", player);

  socket.on("player-update", (data) => {
    if (!data || typeof data !== "object") return;

    const current = players.get(socket.id);
    if (!current) return;

    for (const key of ["x", "y", "z", "rotation"]) {
      if (Number.isFinite(data[key])) {
        current[key] = Math.max(-10000, Math.min(10000, data[key]));
      }
    }

    if (typeof data.name === "string") {
      current.name = data.name.slice(0, 20);
    }

    if (typeof data.animation === "string") {
      current.animation = data.animation.slice(0, 20);
    }

    socket.broadcast.emit("player-update", current);
  });

  socket.on("disconnect", () => {
    players.delete(socket.id);
    io.emit("player-left", socket.id);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log("3D Multiplayer Server running on " + PORT);
});
