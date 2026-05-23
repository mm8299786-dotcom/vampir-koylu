const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

const server = http.createServer((req, res) => {
  const filePath = path.join(__dirname, "public", "index.html");
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });
let rooms = {};

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function broadcast(room, data) {
  const msg = JSON.stringify(data);
  room.clients.forEach((ws) => {
    if (ws.readyState === 1) ws.send(msg);
  });
}

function sendTo(ws, data) {
  if (ws.readyState === 1) ws.send(JSON.stringify(data));
}

function makeCode() {
  return Math.random().toString(36).slice(2, 7).toUpperCase();
}

function checkNightDone(room) {
  const r = room.state;
  const roles = r.roles;
  const submitted = r.actionsSubmitted;
  const specials = ["vampir", "doktor", "dedektif"].filter((role) => {
    const p = Object.keys(roles).find((n) => roles[n] === role);
    return p && r.alive.includes(p);
  });
  const koyluPlayers = r.alive.filter((n) => roles[n] === "koylu");
  const allDone =
    specials.every((role) => {
      const p = Object.keys(roles).find((n) => roles[n] === role);
      return submitted[p];
    }) && koyluPlayers.every((n) => submitted[n]);
  if (!allDone || r._resolving) return;
  r._resolving = true;
  resolveNight(room);
}

function resolveNight(room) {
  const r = room.state;
  const killed = r.nightActions.vampir || null;
  const saved = r.nightActions.doktor || null;
  let newAlive = [...r.alive],
    newDead = [...r.dead],
    logMsg;
  if (killed && killed !== saved && newAlive.includes(killed)) {
    newAlive = newAlive.filter((p) => p !== killed);
    newDead.push(killed);
    logMsg = `💀 ${killed} geceyi atlatamadı...`;
  } else if (killed && killed === saved) {
    logMsg = `✨ Doktor birini kurtardı!`;
  } else {
    logMsg = `🌙 Bu gece kimse ölmedi.`;
  }
  r.alive = newAlive;
  r.dead = newDead;
  r.log.push(logMsg);
  const vampirPlayer = Object.keys(r.roles).find(
    (n) => r.roles[n] === "vampir"
  );
  if (!newAlive.includes(vampirPlayer)) {
    r.phase = "end";
    r.winTeam = "koylu";
    r._resolving = false;
    r.aiMessage = "🌅 Vampir öldürüldü! Köylüler kazandı!";
    broadcast(room, { type: "room", state: r });
    return;
  }
  if (newAlive.length <= 2) {
    r.phase = "end";
    r.winTeam = "vampir";
    r._resolving = false;
    r.aiMessage = "🧛 Vampir köyü ele geçirdi! Karanlık her yere yayıldı...";
    broadcast(room, { type: "room", state: r });
    return;
  }
  const died = killed && killed !== saved ? killed : null;
  r.phase = "day";
  r.nightActions = {};
  r.actionsSubmitted = {};
  r.votes = {};
  r.voteSubmitted = {};
  r._resolving = false;
  r.aiMessage = died
    ? `☀️ ${died} ölü bulundu. Tartışın!`
    : `☀️ Kimse ölmedi! Vampir aramızda. Tartışın!`;
  broadcast(room, { type: "room", state: r });
}

function checkDayDone(room) {
  const r = room.state;
  if (!r.alive.every((n) => r.voteSubmitted[n]) || r._resolving) return;
  r._resolving = true;
  resolveDay(room);
}

function resolveDay(room) {
  const r = room.state;
  const tally = {};
  Object.values(r.votes).forEach((v) => {
    tally[v] = (tally[v] || 0) + 1;
  });
  let maxV = 0,
    votedOut = null;
  for (const [n, c] of Object.entries(tally)) {
    if (c > maxV) {
      maxV = c;
      votedOut = n;
    }
  }
  let newAlive = [...r.alive],
    newDead = [...r.dead],
    logMsg;
  if (votedOut && newAlive.includes(votedOut)) {
    newAlive = newAlive.filter((p) => p !== votedOut);
    newDead.push(votedOut);
    const roleLabel = {
      vampir: "VAMPİR",
      doktor: "DOKTOR",
      dedektif: "DEDEKTİF",
      koylu: "KÖYLÜ",
    }[r.roles[votedOut]];
    logMsg = `🗳️ ${votedOut} linç edildi! (${roleLabel})`;
  } else {
    logMsg = "🗳️ Oy eşitliği — kimse linç edilmedi.";
  }
  r.alive = newAlive;
  r.dead = newDead;
  r.log.push(logMsg);
  const vampirPlayer = Object.keys(r.roles).find(
    (n) => r.roles[n] === "vampir"
  );
  if (!newAlive.includes(vampirPlayer)) {
    r.phase = "end";
    r.winTeam = "koylu";
    r._resolving = false;
    r.aiMessage = "🌅 Vampir linç edildi! Köylüler kazandı!";
    broadcast(room, { type: "room", state: r });
    return;
  }
  if (newAlive.length <= 2) {
    r.phase = "end";
    r.winTeam = "vampir";
    r._resolving = false;
    r.aiMessage = "🧛 Vampir kazandı! Köylüler yenildi...";
    broadcast(room, { type: "room", state: r });
    return;
  }
  r.round += 1;
  r.phase = "night";
  r.votes = {};
  r.voteSubmitted = {};
  r.nightActions = {};
  r.actionsSubmitted = {};
  r._resolving = false;
  r.aiMessage = `🌙 Gece ${r.round} çöküyor...`;
  broadcast(room, { type: "room", state: r });
}

wss.on("connection", (ws) => {
  let myRoom = null,
    myName = null;
  ws.on("message", (raw) => {
    const data = JSON.parse(raw);
    if (data.type === "create") {
      const code = makeCode();
      const state = {
        code,
        phase: "lobby",
        round: 1,
        players: [{ name: data.name, isHost: true }],
        roles: {},
        alive: [],
        dead: [],
        nightActions: {},
        actionsSubmitted: {},
        votes: {},
        voteSubmitted: {},
        aiMessage: "🦇 Lobi hazır! Arkadaşlarını bekle.",
        log: [],
        winTeam: null,
        _resolving: false,
      };
      rooms[code] = { state, clients: new Map() };
      myRoom = rooms[code];
      myName = data.name;
      myRoom.clients.set(myName, ws);
      sendTo(ws, { type: "joined", code, state });
    }
    if (data.type === "join") {
      const room = rooms[data.code];
      if (!room) {
        sendTo(ws, { type: "error", msg: "Oda bulunamadı!" });
        return;
      }
      if (room.state.phase !== "lobby") {
        sendTo(ws, { type: "error", msg: "Oyun başladı!" });
        return;
      }
      if (room.state.players.find((p) => p.name === data.name)) {
        sendTo(ws, { type: "error", msg: "Bu isim alınmış!" });
        return;
      }
      if (room.state.players.length >= 5) {
        sendTo(ws, { type: "error", msg: "Oda dolu!" });
        return;
      }
      myRoom = room;
      myName = data.name;
      room.state.players.push({ name: data.name, isHost: false });
      room.clients.set(myName, ws);
      broadcast(room, { type: "room", state: room.state });
      sendTo(ws, { type: "joined", code: data.code, state: room.state });
    }
    if (data.type === "start") {
      if (!myRoom) return;
      const r = myRoom.state;
      if (r.players.length < 5) return;
      const names = r.players.map((p) => p.name);
      const rolePool = shuffle([
        "vampir",
        "doktor",
        "dedektif",
        "koylu",
        "koylu",
      ]);
      names.forEach((n, i) => {
        r.roles[n] = rolePool[i];
      });
      r.alive = [...names];
      r.phase = "night";
      r.round = 1;
      r.log = ["🌙 Oyun başladı!"];
      r.aiMessage = "🌙 Gece başlıyor!";
      myRoom.clients.forEach((clientWs, clientName) => {
        sendTo(clientWs, {
          type: "room",
          state: r,
          myRole: r.roles[clientName],
        });
      });
    }
    if (data.type === "nightAction") {
      if (!myRoom) return;
      const r = myRoom.state;
      r.nightActions[data.role] = data.target || null;
      r.actionsSubmitted[myName] = true;
      broadcast(myRoom, { type: "room", state: r });
      checkNightDone(myRoom);
    }
    if (data.type === "vote") {
      if (!myRoom) return;
      const r = myRoom.state;
      r.votes[myName] = data.target;
      r.voteSubmitted[myName] = true;
      broadcast(myRoom, { type: "room", state: r });
      checkDayDone(myRoom);
    }
  });
  ws.on("close", () => {
    if (myRoom && myName) myRoom.clients.delete(myName);
  });
});

const PORT = process.env.PORT || 8080;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
