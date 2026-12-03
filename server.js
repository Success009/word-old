const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = parseInt(process.env.PORT || '3050', 10);

// Word Bank with Paired Words for Unknown Imposter & Categorized Lists
const WORD_PAIRS = {
  animals: [
    ['Dog', 'Wolf'], ['Cat', 'Tiger'], ['Lion', 'Leopard'], ['Horse', 'Donkey'],
    ['Cow', 'Buffalo'], ['Sheep', 'Goat'], ['Duck', 'Goose'], ['Chicken', 'Turkey'],
    ['Rabbit', 'Hare'], ['Mouse', 'Hamster'], ['Frog', 'Toad'], ['Bee', 'Wasp'],
    ['Dolphin', 'Whale'], ['Shark', 'Dolphin'], ['Eagle', 'Hawk'], ['Bear', 'Panda'],
    ['Monkey', 'Chimpanzee'], ['Elephant', 'Rhino'], ['Snake', 'Lizard'], ['Fox', 'Jackal']
  ],
  food: [
    ['Apple', 'Pear'], ['Coffee', 'Tea'], ['Pizza', 'Burger'], ['Bread', 'Roti'],
    ['Milk', 'Juice'], ['Cake', 'Pastry'], ['Orange', 'Lemon'], ['Butter', 'Cheese'],
    ['Rice', 'Noodles'], ['Ice Cream', 'Kulfi'], ['Cookie', 'Biscuit'], ['Chocolate', 'Candy'],
    ['Banana', 'Mango'], ['Potato', 'Tomato'], ['Egg', 'Omelette'], ['Soup', 'Stew']
  ],
  objects: [
    ['Pen', 'Pencil'], ['Chair', 'Stool'], ['Door', 'Window'], ['Laptop', 'Tablet'],
    ['Clock', 'Watch'], ['Backpack', 'Handbag'], ['Plate', 'Bowl'], ['Spoon', 'Fork'],
    ['Shoes', 'Slippers'], ['Hat', 'Cap'], ['Mirror', 'Glass'], ['Phone', 'Walkie-talkie'],
    ['Glasses', 'Goggles'], ['Umbrella', 'Raincoat'], ['Bed', 'Sofa'], ['Book', 'Notebook'],
    ['Headphones', 'Earphones'], ['Cup', 'Mug'], ['Key', 'Lock'], ['Guitar', 'Violin']
  ],
  nature: [
    ['River', 'Ocean'], ['Mountain', 'Hill'], ['Forest', 'Jungle'], ['Lake', 'Pond'],
    ['Sun', 'Moon'], ['Rain', 'Snow'], ['Desert', 'Beach'], ['Cloud', 'Fog'],
    ['Star', 'Planet'], ['Wind', 'Breeze'], ['Fire', 'Flame'], ['Tree', 'Bush']
  ],
  places: [
    ['School', 'College'], ['Hotel', 'Resort'], ['Hospital', 'Clinic'], ['Airport', 'Station'],
    ['Village', 'Town'], ['City', 'Metropolis'], ['Park', 'Garden'], ['Shop', 'Mall'],
    ['Library', 'Bookstore'], ['Cinema', 'Theater'], ['Kitchen', 'Dining Room'], ['Gym', 'Stadium']
  ]
};

const ALL_WORDS = [
  ...Object.values(WORD_PAIRS).flatMap(pairs => pairs.flatMap(p => p)),
  'Dolphin', 'Camera', 'Paper', 'Wallet', 'Toothbrush', 'Soap', 'Bottle',
  'Bridge', 'Street', 'Road', 'Radio', 'Charger', 'Keyboard', 'Helmet',
  'Bracelet', 'Perfume', 'Bucket', 'Ticket', 'Airplane', 'Train', 'Ship'
];

let config = {
  imposters: 1,
  unknownImposter: true,
  category: 'all',
  minPlayers: 2
};

let currentGame = null;
const players = new Map(); // deviceId -> { ws, deviceId, name, lastPing, joinedAt }

// Pick a word pair or word
function selectWords(categoryName, isUnknownMode) {
  let pool = [];
  if (categoryName === 'all' || !WORD_PAIRS[categoryName]) {
    pool = Object.values(WORD_PAIRS).flat();
  } else {
    pool = WORD_PAIRS[categoryName];
  }

  const randomPair = pool[Math.floor(Math.random() * pool.length)];
  const swap = Math.random() > 0.5;
  const mainWord = swap ? randomPair[0] : randomPair[1];
  const imposterWord = swap ? randomPair[1] : randomPair[0];

  return { mainWord, imposterWord };
}

// HTTP Server
const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host}`);
  let pathname = parsedUrl.pathname;

  // Handle path routing for /word or /
  if (pathname === '/word' || pathname === '/word/') {
    pathname = '/index.html';
  } else if (pathname.startsWith('/word/')) {
    pathname = pathname.replace('/word', '');
  }

  if (pathname === '/') {
    pathname = '/index.html';
  }

  // Health check endpoint
  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok', playersCount: players.size, currentGame: !!currentGame }));
  }

  const filePath = path.join(__dirname, pathname);

  // Prevent directory traversal
  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (pathname !== '/index.html') {
        // Fallback to index.html for SPA routing
        return fs.readFile(path.join(__dirname, 'index.html'), (err2, fallbackData) => {
          if (err2) {
            res.writeHead(404);
            return res.end('Not Found');
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(fallbackData);
        });
      }
      res.writeHead(404);
      return res.end('File Not Found');
    }

    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon'
    };

    const contentType = mimeTypes[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  });
});

// WebSocket Server
const wss = new WebSocketServer({ server });

function getActivePlayersList() {
  const now = Date.now();
  const active = [];
  for (const [id, p] of players.entries()) {
    if (p.ws.readyState === WebSocket.OPEN && (now - p.lastPing < 30000)) {
      active.push({ id, name: p.name || `Player ${active.length + 1}` });
    }
  }
  return active;
}

function broadcastLobbyState() {
  const activePlayers = getActivePlayersList();
  const payload = JSON.stringify({
    type: 'lobby_update',
    playerCount: activePlayers.length,
    players: activePlayers,
    config,
    hasActiveGame: !!currentGame && currentGame.state === 'playing'
  });

  for (const player of players.values()) {
    if (player.ws.readyState === WebSocket.OPEN) {
      player.ws.send(payload);
    }
  }
}

function broadcastReveal() {
  if (!currentGame) return;
  currentGame.state = 'revealed';

  const payload = JSON.stringify({
    type: 'game_reveal',
    word: currentGame.word,
    imposterWord: currentGame.imposterWord,
    imposters: currentGame.imposters,
    starter: currentGame.starter,
    unknownImposter: currentGame.unknownImposter
  });

  for (const player of players.values()) {
    if (player.ws.readyState === WebSocket.OPEN) {
      player.ws.send(payload);
    }
  }
}

function startGame(requestedByDeviceId) {
  const activePlayers = getActivePlayersList();
  
  if (activePlayers.length < 1) {
    return { error: 'No players connected.' };
  }

  const playerIds = activePlayers.map(p => p.id);
  const shuffled = [...playerIds].sort(() => Math.random() - 0.5);

  let numImposters = parseInt(config.imposters || 1, 10);
  if (playerIds.length <= 1) {
    // Solo test mode allowed so users can test immediately!
    numImposters = 0;
  } else {
    numImposters = Math.max(1, Math.min(numImposters, playerIds.length - 1));
  }

  const imposters = shuffled.slice(0, numImposters);
  const starter = shuffled[Math.floor(Math.random() * shuffled.length)];

  const { mainWord, imposterWord } = selectWords(config.category, config.unknownImposter);

  currentGame = {
    state: 'playing',
    word: mainWord,
    imposterWord: imposterWord,
    category: config.category,
    imposters,
    starter,
    players: playerIds,
    unknownImposter: config.unknownImposter,
    startedAt: Date.now()
  };

  // Send tailored payload to each active player securely
  for (const pid of playerIds) {
    const playerObj = players.get(pid);
    if (!playerObj || playerObj.ws.readyState !== WebSocket.OPEN) continue;

    const isImposter = imposters.includes(pid);
    const isStarter = (starter === pid);

    let rolePayload;
    if (isImposter) {
      if (config.unknownImposter) {
        // Unknown imposter thinks they are a normal player with their assigned word
        rolePayload = {
          type: 'game_start',
          role: 'player',
          word: imposterWord,
          isStarter,
          isImposter: false, // Hidden from client to prevent inspect cheating
          unknownMode: true,
          playerCount: playerIds.length,
          timestamp: currentGame.startedAt
        };
      } else {
        // Classic imposter mode
        rolePayload = {
          type: 'game_start',
          role: 'imposter',
          word: null,
          isStarter,
          isImposter: true,
          unknownMode: false,
          playerCount: playerIds.length,
          timestamp: currentGame.startedAt
        };
      }
    } else {
      // Regular player
      rolePayload = {
        type: 'game_start',
        role: 'player',
        word: mainWord,
        isStarter,
        isImposter: false,
        unknownMode: config.unknownImposter,
        playerCount: playerIds.length,
        timestamp: currentGame.startedAt
      };
    }

    playerObj.ws.send(JSON.stringify(rolePayload));
  }

  return { success: true };
}

wss.on('connection', (ws) => {
  let clientDeviceId = null;

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message.toString());
      const now = Date.now();

      switch (data.type) {
        case 'join': {
          clientDeviceId = data.deviceId || `device_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
          players.set(clientDeviceId, {
            ws,
            deviceId: clientDeviceId,
            name: data.name || `Player ${players.size + 1}`,
            lastPing: now,
            joinedAt: now
          });

          ws.send(JSON.stringify({
            type: 'joined',
            deviceId: clientDeviceId,
            config
          }));

          // If game is currently in progress, restore state for this device if possible
          if (currentGame && currentGame.state === 'playing' && currentGame.players.includes(clientDeviceId)) {
            const isImposter = currentGame.imposters.includes(clientDeviceId);
            const isStarter = (currentGame.starter === clientDeviceId);
            let displayWord = currentGame.word;
            let role = 'player';
            let isImp = false;

            if (isImposter) {
              if (currentGame.unknownImposter) {
                displayWord = currentGame.imposterWord;
              } else {
                role = 'imposter';
                isImp = true;
                displayWord = null;
              }
            }

            ws.send(JSON.stringify({
              type: 'game_start',
              role,
              word: displayWord,
              isStarter,
              isImposter: isImp,
              unknownMode: currentGame.unknownImposter,
              playerCount: currentGame.players.length,
              timestamp: currentGame.startedAt
            }));
          }

          broadcastLobbyState();
          break;
        }

        case 'ping': {
          if (clientDeviceId && players.has(clientDeviceId)) {
            players.get(clientDeviceId).lastPing = now;
          }
          ws.send(JSON.stringify({ type: 'pong' }));
          break;
        }

        case 'updateConfig': {
          if (data.config) {
            config = {
              imposters: Math.max(1, parseInt(data.config.imposters || 1, 10)),
              unknownImposter: !!data.config.unknownImposter,
              category: data.config.category || 'all',
              minPlayers: Math.max(1, parseInt(data.config.minPlayers || 2, 10))
            };
            broadcastLobbyState();
          }
          break;
        }

        case 'startGame': {
          startGame(clientDeviceId);
          break;
        }

        case 'revealGame': {
          broadcastReveal();
          break;
        }

        case 'resetGame': {
          currentGame = null;
          broadcastLobbyState();
          break;
        }
      }
    } catch (e) {
      console.error('WebSocket message parsing error:', e);
    }
  });

  ws.on('close', () => {
    if (clientDeviceId && players.has(clientDeviceId)) {
      players.delete(clientDeviceId);
      broadcastLobbyState();
    }
  });

  ws.on('error', (err) => {
    console.error('WebSocket connection error:', err);
  });
});

// Periodic ping cleanup
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const [id, p] of players.entries()) {
    if (p.ws.readyState !== WebSocket.OPEN || (now - p.lastPing > 40000)) {
      try { p.ws.terminate(); } catch (_) {}
      players.delete(id);
      changed = true;
    }
  }
  if (changed) {
    broadcastLobbyState();
  }
}, 10000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Word Imposter server running at http://0.0.0.0:${PORT}`);
});
