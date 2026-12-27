import http from 'node:http';
import path from 'node:path';
import { existsSync } from 'node:fs';
import express from 'express';
import cors from 'cors';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  CanvasElement,
  CanvasPeer,
  ClientCanvasMsg,
  ServerCanvasMsg,
} from '../src/shared/protocol.ts';

interface RoomData {
  elements: Map<string, CanvasElement>;
  peers: Map<string, CanvasPeer>;
}

const PORT = Number(process.env.PORT ?? 4300);

function seedElements(): CanvasElement[] {
  const now = Date.now();
  return [
    {
      id: 'el-node-1',
      type: 'rect',
      x: 120,
      y: 120,
      w: 210,
      h: 90,
      label: 'Client Canvas (Pan / Zoom)',
      color: '#22d3ee',
      updatedAt: now,
    },
    {
      id: 'el-arrow-1',
      type: 'arrow',
      x1: 330,
      y1: 165,
      x2: 430,
      y2: 165,
      color: '#818cf8',
      updatedAt: now,
    },
    {
      id: 'el-node-2',
      type: 'rect',
      x: 430,
      y: 120,
      w: 220,
      h: 90,
      label: 'WebSocket Delta Sync',
      color: '#34d399',
      updatedAt: now,
    },
    {
      id: 'el-sticky-1',
      type: 'sticky',
      x: 150,
      y: 260,
      w: 230,
      h: 140,
      text: 'Try wheel zoom, drag shapes, double-click to edit, or toggle Offline Mode to queue deltas!',
      color: '#fef08a',
      updatedAt: now,
    },
  ];
}

async function bootstrap() {
  const rooms = new Map<string, RoomData>();
  const socketInfo = new Map<WebSocket, { roomId?: string; clientId?: string }>();

  function getRoom(roomId: string): RoomData {
    let room = rooms.get(roomId);
    if (!room) {
      const elements = new Map<string, CanvasElement>();
      for (const el of seedElements()) elements.set(el.id, el);
      room = { elements, peers: new Map() };
      rooms.set(roomId, room);
    }
    return room;
  }

  const app = express();
  app.use(cors());
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', rooms: rooms.size });
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  if (existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  function broadcastRoom(roomId: string, msg: ServerCanvasMsg, exclude?: WebSocket) {
    const raw = JSON.stringify(msg);
    for (const client of wss.clients) {
      if (client === exclude || client.readyState !== WebSocket.OPEN) continue;
      if (socketInfo.get(client)?.roomId === roomId) {
        client.send(raw);
      }
    }
  }

  wss.on('connection', (ws) => {
    socketInfo.set(ws, {});

    ws.on('message', (data) => {
      let msg: ClientCanvasMsg;
      try {
        msg = JSON.parse(data.toString()) as ClientCanvasMsg;
      } catch {
        return;
      }

      if (msg.type === 'JOIN') {
        const room = getRoom(msg.roomId);
        room.peers.set(msg.peer.clientId, msg.peer);
        socketInfo.set(ws, { roomId: msg.roomId, clientId: msg.peer.clientId });

        const snap: ServerCanvasMsg = {
          type: 'SNAPSHOT',
          elements: Array.from(room.elements.values()),
          peers: Array.from(room.peers.values()),
        };
        ws.send(JSON.stringify(snap));
        broadcastRoom(msg.roomId, { type: 'PEER_JOINED', peer: msg.peer }, ws);
        return;
      }

      const room = getRoom(msg.roomId);

      if (msg.type === 'CURSOR') {
        const peer = room.peers.get(msg.clientId);
        if (peer) peer.cursor = { x: msg.x, y: msg.y };
        broadcastRoom(
          msg.roomId,
          { type: 'CURSOR', clientId: msg.clientId, x: msg.x, y: msg.y },
          ws
        );
        return;
      }

      if (msg.type === 'UPSERT') {
        const accepted: CanvasElement[] = [];
        for (const incoming of msg.elements) {
          const existing = room.elements.get(incoming.id);
          // Last-writer-wins by updatedAt timestamp for clean offline merge
          if (!existing || incoming.updatedAt >= existing.updatedAt) {
            room.elements.set(incoming.id, incoming);
            accepted.push(incoming);
          }
        }
        if (accepted.length > 0) {
          broadcastRoom(msg.roomId, { type: 'UPSERT', elements: accepted }, ws);
        }
        return;
      }

      if (msg.type === 'DELETE') {
        for (const id of msg.ids) room.elements.delete(id);
        broadcastRoom(msg.roomId, { type: 'DELETE', ids: msg.ids }, ws);
      }
    });

    ws.on('close', () => {
      const info = socketInfo.get(ws);
      socketInfo.delete(ws);
      if (info?.roomId && info.clientId) {
        const room = rooms.get(info.roomId);
        room?.peers.delete(info.clientId);
        broadcastRoom(info.roomId, { type: 'PEER_LEFT', clientId: info.clientId });
      }
    });
  });

  server.listen(PORT, () => {
    console.log(`[CollabCanvas] WS Server listening on http://localhost:${PORT}/ws`);
  });
}

void bootstrap();
