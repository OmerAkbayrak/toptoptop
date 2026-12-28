import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer as createViteServer } from 'vite';
import {
  ClientToServerMsg,
  MpRoomSettings,
  MpRoomSummary,
  MpSlotInfo,
  sanitizePlayerName,
  sanitizeRole,
  sanitizeRoomCode,
  ServerToClientMsg,
  solveDippingShot,
} from './src/game/mpProtocol.ts';
import { AnimState, DiveHeight, PITCH, PlayerRole, TeamId, TimeOfDay } from './src/game/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

interface ServerPlayerSlot {
  slotId: string;
  team: TeamId;
  role: PlayerRole;
  number: number;
  name: string;
  defaultName: string;
  isGK: boolean;
  homeX: number;
  homeZ: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;
  anim: AnimState;
  stamina: number;
  client: WebSocket | null;
  lastActionMs: number;
  kickCooldown: number;
  tackleCooldown: number;
  stunTimer: number;
  callPassTimer: number;
  callPassSeq: number;
  diveHeight: DiveHeight;
}

interface ServerBall {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ox: number;
  oy: number;
  oz: number;
  ownerSlotId: string | null;
  lastTouchTeam: TeamId;
  lastTouchName: string;
  pickupLock: number;
  shotTimer: number;
}

interface Room {
  code: string;
  timeOfDay: TimeOfDay;
  settings: MpRoomSettings;
  phase: 'lobby' | 'kickoff' | 'playing' | 'goal' | 'ended';
  phaseTimer: number;
  clockSec: number;
  matchDurationSec: number;
  homeScore: number;
  awayScore: number;
  bannerText: string;
  lastGoalTeam: TeamId | null;
  lastGoalScorer: string;
  slots: ServerPlayerSlot[];
  ball: ServerBall;
  tick: number;
  callSeq: number;
  lastBroadcastMs: number;
  emptySinceMs: number | null;
  slotsDirty: boolean;
}

const ALLOWED_ANIMS = new Set<AnimState>([
  'idle',
  'locomotion',
  'kick',
  'pass',
  'slideTackle',
  'standingTackle',
  'skill',
  'header',
  'gkDiveLeft',
  'gkDiveRight',
  'gkCatch',
  'celebrate',
]);

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r1 = (n: number): number => Math.round(n * 10) / 10;

// Well-spaced symmetric 5v5 formation covering wings, center & defense
const SLOT_TEMPLATE: {
  slotId: string;
  team: TeamId;
  role: PlayerRole;
  number: number;
  defaultName: string;
  x: number;
  z: number;
}[] = [
  { slotId: 'home_10', team: 'home', role: 'FW', number: 10, defaultName: 'K. Yılmaz', x: 0, z: -2.0 },
  { slotId: 'home_8', team: 'home', role: 'MF', number: 8, defaultName: 'M. Arslan', x: -12.5, z: -10 },
  { slotId: 'home_4', team: 'home', role: 'DF', number: 4, defaultName: 'E. Demir', x: -10.5, z: -23 },
  { slotId: 'home_5', team: 'home', role: 'DF', number: 5, defaultName: 'A. Kaya', x: 10.5, z: -23 },
  { slotId: 'home_1', team: 'home', role: 'GK', number: 1, defaultName: 'Y. Aksoy', x: 0, z: -35.8 },
  { slotId: 'away_9', team: 'away', role: 'FW', number: 9, defaultName: 'L. Silva', x: 0, z: 5.5 },
  { slotId: 'away_8', team: 'away', role: 'MF', number: 8, defaultName: 'M. Rossi', x: 12.5, z: 10 },
  { slotId: 'away_4', team: 'away', role: 'DF', number: 4, defaultName: 'D. Weber', x: -10.5, z: 23 },
  { slotId: 'away_5', team: 'away', role: 'DF', number: 5, defaultName: 'H. Brandt', x: 10.5, z: 23 },
  { slotId: 'away_1', team: 'away', role: 'GK', number: 1, defaultName: 'K. Mori', x: 0, z: 35.8 },
];

const rooms = new Map<string, Room>();
const socketMeta = new WeakMap<
  WebSocket,
  { roomCode: string; slotId: string; rateCount: number; rateReset: number; lastSeenMs: number }
>();

function sendMsg(ws: WebSocket | null, msg: ServerToClientMsg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // socket closing mid-send
    }
  }
}

function broadcastRoom(room: Room, msg: ServerToClientMsg) {
  const payload = JSON.stringify(msg);
  for (const s of room.slots) {
    if (s.client && s.client.readyState === WebSocket.OPEN) {
      try {
        s.client.send(payload);
      } catch {
        // socket closing mid-broadcast
      }
    }
  }
}

function isSlotActive(room: Room, s: ServerPlayerSlot): boolean {
  if (s.client !== null) return true;
  if (s.isGK) return room.settings.fillGkBots;
  return room.settings.fillOutfieldBots;
}

function createRoom(code: string, timeOfDay: TimeOfDay = 'day'): Room {
  const slots: ServerPlayerSlot[] = SLOT_TEMPLATE.map((t) => ({
    slotId: t.slotId,
    team: t.team,
    role: t.role,
    number: t.number,
    name: t.defaultName,
    defaultName: t.defaultName,
    isGK: t.role === 'GK',
    homeX: t.x,
    homeZ: t.z,
    x: t.x,
    z: t.z,
    vx: 0,
    vz: 0,
    facing: t.team === 'home' ? 0 : Math.PI,
    anim: 'idle',
    stamina: 1,
    client: null,
    lastActionMs: 0,
    kickCooldown: 0,
    tackleCooldown: 0,
    stunTimer: 0,
    callPassTimer: 0,
    callPassSeq: 0,
    diveHeight: 'mid',
  }));

  const room: Room = {
    code,
    timeOfDay,
    // Bots are OPT-IN per user request!
    settings: {
      fillOutfieldBots: false,
      fillGkBots: false,
    },
    phase: 'lobby',
    phaseTimer: 0,
    clockSec: 0,
    matchDurationSec: 180,
    homeScore: 0,
    awayScore: 0,
    bannerText: '',
    lastGoalTeam: null,
    lastGoalScorer: '',
    slots,
    ball: {
      x: 0,
      y: PITCH.ballRadius,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      ox: 0,
      oy: 0,
      oz: 0,
      ownerSlotId: null,
      lastTouchTeam: 'home',
      lastTouchName: '',
      pickupLock: 0,
      shotTimer: 0,
    },
    tick: 0,
    callSeq: 0,
    lastBroadcastMs: 0,
    emptySinceMs: null,
    slotsDirty: true,
  };
  rooms.set(code, room);
  return room;
}

function resetRoomKickoff(room: Room, kickoffTeam: TeamId, startPlaying = true) {
  for (const s of room.slots) {
    s.x = s.homeX;
    s.z = s.homeZ;
    if (s.slotId === 'home_10') s.z = kickoffTeam === 'home' ? -1.4 : -6.5;
    if (s.slotId === 'away_9') s.z = kickoffTeam === 'away' ? 1.4 : 6.5;
    s.vx = 0;
    s.vz = 0;
    s.facing = s.team === 'home' ? 0 : Math.PI;
    s.anim = 'idle';
    s.kickCooldown = 0;
    s.tackleCooldown = 0;
    s.stunTimer = 0;
    s.callPassTimer = 0;
  }
  room.ball.x = 0;
  room.ball.y = PITCH.ballRadius;
  room.ball.z = 0;
  room.ball.vx = 0;
  room.ball.vy = 0;
  room.ball.vz = 0;
  room.ball.ox = 0;
  room.ball.oy = 0;
  room.ball.oz = 0;
  room.ball.ownerSlotId = null;
  room.ball.pickupLock = 0.25;
  room.ball.shotTimer = 0;

  if (startPlaying) {
    room.phase = 'kickoff';
    room.phaseTimer = 1.15;
    room.bannerText = kickoffTeam === 'home' ? 'BAŞLAMA VURUŞU' : 'RAKİP BAŞLIYOR';
    broadcastRoom(room, { type: 'event', kind: 'whistle', x: 0, y: 0, z: 0 });
  }
}

function humanCount(room: Room): number {
  return room.slots.filter((s) => s.client !== null).length;
}

function findFreeSlot(
  room: Room,
  preferredTeam: TeamId | 'auto',
  preferredRole: PlayerRole
): ServerPlayerSlot | null {
  const order: TeamId[] =
    preferredTeam === 'home'
      ? ['home', 'away']
      : preferredTeam === 'away'
        ? ['away', 'home']
        : (() => {
            const h = room.slots.filter((s) => s.team === 'home' && s.client).length;
            const a = room.slots.filter((s) => s.team === 'away' && s.client).length;
            return h <= a ? ['home', 'away'] : ['away', 'home'];
          })();

  // 1. Exact preferred team + exact preferred role
  for (const team of order) {
    const exact = room.slots.find((s) => s.team === team && s.role === preferredRole && s.client === null);
    if (exact) return exact;
  }
  // 2. Same team any outfield slot
  for (const team of order) {
    const outfield = room.slots.find((s) => s.team === team && !s.isGK && s.client === null);
    if (outfield) return outfield;
  }
  // 3. Any open slot
  return room.slots.find((s) => s.client === null) || null;
}

function handleAction(
  room: Room,
  slot: ServerPlayerSlot,
  msg: Extract<ClientToServerMsg, { type: 'action' }>
) {
  if (room.phase !== 'playing') return;
  const now = Date.now();
  if (now - slot.lastActionMs < 110) return;
  slot.lastActionMs = now;

  const b = room.ball;
  const dxBall = b.x - slot.x;
  const dzBall = b.z - slot.z;
  const distBall = Math.hypot(dxBall, dzBall);

  // Call for Pass (when player doesn't have the ball!)
  if (msg.kind === 'callPass') {
    slot.callPassTimer = 2.6;
    slot.callPassSeq = ++room.callSeq;
    broadcastRoom(room, { type: 'event', kind: 'callPass', x: slot.x, y: 2, z: slot.z, team: slot.team });
    return;
  }

  // Goalkeeper specific moves (6-direction low/mid/high diagonal dives!)
  if (msg.kind === 'gkDiveLeft' || msg.kind === 'gkDiveRight') {
    if (slot.tackleCooldown > 0) return;
    const dh: DiveHeight = msg.diveHeight === 'low' || msg.diveHeight === 'high' ? msg.diveHeight : 'mid';
    slot.tackleCooldown = 0.72;
    slot.anim = msg.kind;
    slot.diveHeight = dh;
    slot.facing = slot.team === 'home' ? 0 : Math.PI;
    const inHeightWindow =
      dh === 'low'
        ? b.y < 1.25
        : dh === 'high'
          ? b.y >= 0.65 && b.y < 2.95
          : b.y >= 0.15 && b.y < 2.2;
    const reach = dh === 'high' ? 3.25 : 3.05;
    if (distBall < reach && inHeightWindow && !b.ownerSlotId) {
      b.ownerSlotId = slot.slotId;
      b.lastTouchTeam = slot.team;
      b.lastTouchName = slot.name;
      b.pickupLock = 0.35;
      b.shotTimer = 0;
      broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.4 });
    }
    return;
  }

  if (msg.kind === 'gkRush') {
    if (distBall < 2.4 && b.y < 2.0) {
      b.ownerSlotId = slot.slotId;
      b.lastTouchTeam = slot.team;
      b.lastTouchName = slot.name;
      slot.anim = 'gkCatch';
      broadcastRoom(room, { type: 'event', kind: 'tackle', x: b.x, y: b.y, z: b.z });
    }
    return;
  }

  if (msg.kind === 'tackle' || msg.kind === 'slide') {
    if (slot.tackleCooldown > 0) return;
    slot.tackleCooldown = msg.kind === 'slide' ? 1.0 : 0.58;
    slot.anim = msg.kind === 'slide' ? 'slideTackle' : 'standingTackle';
    const reach = msg.kind === 'slide' ? 2.55 : 1.95;
    if (distBall < reach && b.y < 1.25 && b.ownerSlotId !== slot.slotId) {
      const victim = b.ownerSlotId ? room.slots.find((s) => s.slotId === b.ownerSlotId) : null;
      if (victim && victim.stunTimer <= 0 && victim.team !== slot.team) {
        victim.stunTimer = 0.7;
        b.ownerSlotId = slot.slotId;
        b.lastTouchTeam = slot.team;
        b.lastTouchName = slot.name;
        b.pickupLock = 0.25;
        broadcastRoom(room, { type: 'event', kind: 'tackle', x: b.x, y: b.y, z: b.z });
      } else if (!victim) {
        b.ownerSlotId = slot.slotId;
        b.lastTouchTeam = slot.team;
        b.lastTouchName = slot.name;
      }
    }
    return;
  }

  if (msg.kind === 'skill') {
    slot.anim = 'skill';
    return;
  }

  // Kick / Finesse / Lob / Pass / Through / GK Punt
  if (b.ownerSlotId !== slot.slotId && distBall > 2.65) return;

  let nx = Number.isFinite(msg.dirX) ? msg.dirX : Math.sin(slot.facing);
  let nz = Number.isFinite(msg.dirZ) ? msg.dirZ : Math.cos(slot.facing);
  const len = Math.hypot(nx, nz) || 1;
  nx /= len;
  nz /= len;

  const pwr = clamp(msg.power, 0.28, 1.0);
  let speed = 22;
  let vy = 2.8;
  let spinY = 0;
  let shotTopspin: number | null = null;

  if (msg.kind === 'gkPunt') {
    const attackDir = slot.team === 'home' ? 1 : -1;
    nx = clamp(nx * 0.45, -0.45, 0.45);
    nz = attackDir;
    const pl = Math.hypot(nx, nz) || 1;
    nx /= pl;
    nz /= pl;
    speed = 29;
    vy = 9.4;
    b.shotTimer = 0;
    slot.anim = 'kick';
    broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.9 });
  } else if (
    msg.kind === 'shoot' ||
    msg.kind === 'finesse' ||
    msg.kind === 'lob' ||
    msg.kind === 'power'
  ) {
    b.shotTimer = msg.kind === 'power' ? 2.6 : 2.2;
    const goalZ = slot.team === 'home' ? PITCH.halfLength : -PITCH.halfLength;
    const toGX = -slot.x;
    const toGZ = goalZ - slot.z;
    const gLen = Math.hypot(toGX, toGZ) || 1;
    const align = (nx * toGX + nz * toGZ) / gLen;

    if (msg.kind === 'finesse') {
      // Timed Plase:
      // Green/yellow -> soars HIGH with inward curl, dropping cleanly inside the far corner!
      // Red -> curves the WRONG (opposite) direction away from goal!
      const q = clamp(msg.finesseQuality ?? 0.5, 0, 1);
      const late = Boolean(msg.finesseLate);
      const isRed = Boolean(msg.finesseRed);
      const inwardSign = (slot.x > 0.4 ? -1 : 1) * (slot.team === 'home' ? 1 : -1);

      if (!isRed) {
        const farCornerX = (slot.x > 0.4 ? -1 : 1) * (PITCH.goalWidth * 0.405);
        const scatter = (1 - q) * (Math.random() > 0.5 ? 1 : -1) * 0.85;
        const targetX = clamp(farCornerX + scatter, -PITCH.goalWidth * 0.43, PITCH.goalWidth * 0.43);
        const targetY = clamp(1.78 + q * 0.34, 1.55, PITCH.goalHeight - 0.38);
        speed = 23 + q * 7.5;
        spinY = inwardSign * (15 + q * 16);
        shotTopspin = 18 + q * 10;
        const solved = solveDippingShot(b.x, b.y, b.z, targetX, targetY, goalZ, speed, shotTopspin, spinY);
        const assist = align > -0.35 ? 0.65 + q * 0.35 : 0.35;
        nx = nx * (1 - assist) + solved.nx * assist;
        nz = nz * (1 - assist) + solved.nz * assist;
        const nL = Math.hypot(nx, nz) || 1;
        nx /= nL;
        nz /= nL;
        vy = solved.vy;
      } else {
        // Red zone: wrong-way outward curl away from goal!
        if (align > -0.25) {
          const wrongSideX = (slot.x >= 0 ? 1 : -1) * (PITCH.goalWidth * 0.9 + (1 - q) * 5.2);
          const ax = wrongSideX - slot.x;
          const az = goalZ - slot.z;
          const aL = Math.hypot(ax, az) || 1;
          nx = nx * 0.25 + (ax / aL) * 0.75;
          nz = nz * 0.25 + (az / aL) * 0.75;
          const nL = Math.hypot(nx, nz) || 1;
          nx /= nL;
          nz /= nL;
        }
        spinY = -inwardSign * (18 + (1 - q) * 14);
        speed = 18.5 + q * 6;
        shotTopspin = 10;
        vy = late ? 8.2 + (1 - q) * 6.5 : 4.2 + (1 - q) * 2.6;
      }
    } else if (msg.kind === 'power') {
      // 2-Second Long / Power Shot (Uzaktan Şut)
      const q = clamp(msg.finesseQuality ?? 0.5, 0, 1);
      const late = Boolean(msg.finesseLate);
      const isRed = Boolean(msg.finesseRed);
      const isGreen = !isRed && q >= 0.82;
      if (isGreen) {
        // Soaring high-arc thunderbolt diving straight into top-bins ("tam doksan") or sharp corner!
        const cornerSign = slot.x > 0.5 ? -1 : slot.x < -0.5 ? 1 : Math.random() > 0.5 ? 1 : -1;
        const cornerX = cornerSign * (PITCH.goalWidth * 0.422);
        const goDoksan = Math.random() < 0.74;
        const targetY = goDoksan
          ? PITCH.goalHeight - 0.42 - Math.random() * 0.14
          : 0.48 + Math.random() * 0.25;
        speed = 50 + ((q - 0.82) / 0.18) * 8;
        shotTopspin = goDoksan ? 42 + (q - 0.82) * 35 : 32;
        spinY = 0;
        const solved = solveDippingShot(b.x, b.y, b.z, cornerX, targetY, goalZ, speed, shotTopspin, 0);
        nx = solved.nx;
        nz = solved.nz;
        vy = solved.vy;
      } else if (!isRed) {
        const scatter = (1 - q) * (Math.random() > 0.5 ? 1 : -1) * 1.65;
        const targetX = clamp(scatter, -PITCH.goalWidth * 0.42, PITCH.goalWidth * 0.42);
        const targetY = clamp(1.65 + q * 0.42, 1.4, PITCH.goalHeight - 0.4);
        speed = 36 + q * 12;
        shotTopspin = 28 + q * 10;
        spinY = 0;
        const solved = solveDippingShot(b.x, b.y, b.z, targetX, targetY, goalZ, speed, shotTopspin, 0);
        const assist = align > -0.3 ? 0.68 + q * 0.28 : 0.4;
        nx = nx * (1 - assist) + solved.nx * assist;
        nz = nz * (1 - assist) + solved.nz * assist;
        const nL = Math.hypot(nx, nz) || 1;
        nx /= nL;
        nz /= nL;
        vy = solved.vy;
      } else {
        // Red power shot: sprays wide/over
        const missSide = (slot.x >= 0 ? 1 : -1) * (PITCH.goalWidth * 0.78 + (1 - q) * 6.5);
        const ax = missSide - slot.x;
        const az = goalZ - slot.z;
        const aL = Math.hypot(ax, az) || 1;
        nx = ax / aL;
        nz = az / aL;
        speed = 26 + q * 10;
        shotTopspin = 10;
        vy = late ? 10.5 + (1 - q) * 6.0 : 5.5 + (1 - q) * 3.8;
        spinY = (slot.x >= 0 ? 1 : -1) * (slot.team === 'home' ? 1 : -1) * 14;
      }
    } else if (msg.kind === 'shoot') {
      // Assisted normal shot with reduced camera-angle dependence
      if (align > -0.15) {
        const tx = clamp(slot.x * 0.2 + nx * 4.5, -PITCH.goalWidth * 0.42, PITCH.goalWidth * 0.42);
        const ax = tx - slot.x;
        const az = goalZ - slot.z;
        const aL = Math.hypot(ax, az) || 1;
        nx = nx * 0.24 + (ax / aL) * 0.76;
        nz = nz * 0.24 + (az / aL) * 0.76;
        const nL = Math.hypot(nx, nz) || 1;
        nx /= nL;
        nz /= nL;
      }
      speed = 25 + pwr * 15;
      vy = 3.4 + pwr * 4.4;
      spinY = 0;
    } else {
      speed = 15 + pwr * 9.5;
      vy = 9.0 + pwr * 4.8;
    }
    slot.anim = 'kick';
    broadcastRoom(room, {
      type: 'event',
      kind: 'kick',
      x: b.x,
      y: b.y,
      z: b.z,
      power: msg.kind === 'power' ? 1.0 : pwr,
    });
  } else {
    b.shotTimer = 0;
    // Pass / Through ball — check PRIORITY call-for-pass queue first!
    let target: ServerPlayerSlot | null = null;
    if (slot.client === null) {
      const callers = room.slots
        .filter((s) => s.team === slot.team && s.slotId !== slot.slotId && s.callPassTimer > 0 && isSlotActive(room, s))
        .sort((a, c) => a.callPassSeq - c.callPassSeq);
      if (callers.length > 0) target = callers[0];
    }

    if (!target) {
      let bestScore = -Infinity;
      for (const m of room.slots) {
        if (m.team !== slot.team || m.slotId === slot.slotId || !isSlotActive(room, m)) continue;
        if (m.isGK && msg.kind === 'through') continue;
        const mdx = m.x - slot.x;
        const mdz = m.z - slot.z;
        const md = Math.hypot(mdx, mdz);
        if (md < 2.2 || md > 64) continue;
        const dot = (mdx * nx + mdz * nz) / md;
        if (dot < -0.2) continue;
        const attackBonus = slot.team === 'home' ? mdz * 0.025 : -mdz * 0.025;
        const score = dot * 3.1 - md * 0.012 + attackBonus;
        if (score > bestScore) {
          bestScore = score;
          target = m;
        }
      }
    }

    if (target) {
      target.callPassTimer = 0;
      const lead = msg.kind === 'through' ? 1.0 : 0.42;
      const tx = target.x + target.vx * lead;
      const tz = target.z + target.vz * lead + (msg.kind === 'through' ? (slot.team === 'home' ? 1 : -1) * 5.8 : 0);
      const pdx = tx - b.x;
      const pdz = tz - b.z;
      const pd = Math.hypot(pdx, pdz) || 1;
      nx = pdx / pd;
      nz = pdz / pd;
      speed = clamp(pd * 0.94 + 13 + pwr * 7.5, 14.5, 34);
      vy = msg.loft ? clamp(5.8 + pd * 0.14, 6, 12.2) : clamp(1.3 + pd * 0.095 + pwr * 1.25, 1.4, 5.6);
    } else {
      speed = 18 + pwr * 13;
      vy = msg.loft ? 7.2 : 2.1 + pwr * 1.7;
    }
    slot.anim = 'pass';
    broadcastRoom(room, { type: 'event', kind: 'pass', x: b.x, y: b.y, z: b.z, power: pwr });
  }

  b.ownerSlotId = null;
  b.lastTouchTeam = slot.team;
  b.lastTouchName = slot.name;
  b.pickupLock = 0.24;
  slot.kickCooldown = 0.34;
  b.vx = nx * speed;
  b.vy = vy;
  b.vz = nz * speed;
  const omegaHoriz = shotTopspin !== null ? shotTopspin : speed * 1.35;
  b.ox = nz * omegaHoriz;
  b.oy = spinY;
  b.oz = -nx * omegaHoriz;
}

function stepRoom(room: Room, dt: number) {
  room.tick++;

  for (const s of room.slots) {
    if (s.kickCooldown > 0) s.kickCooldown -= dt;
    if (s.tackleCooldown > 0) s.tackleCooldown -= dt;
    if (s.stunTimer > 0) s.stunTimer -= dt;
    if (s.callPassTimer > 0) s.callPassTimer -= dt;
  }

  if (room.phase === 'lobby') return;

  if (room.phase === 'kickoff') {
    room.phaseTimer -= dt;
    if (room.phaseTimer <= 0) {
      room.phase = 'playing';
      room.bannerText = '';
    }
    return;
  }

  if (room.phase === 'goal') {
    room.phaseTimer -= dt;
    const concedingTeam: TeamId = room.lastGoalTeam === 'home' ? 'away' : 'home';
    const celebrating = room.phaseTimer > 1.8;
    for (const s of room.slots) {
      if (!isSlotActive(room, s)) continue;
      s.callPassTimer = 0;
      if (celebrating) {
        s.vx *= Math.exp(-5 * dt);
        s.vz *= Math.exp(-5 * dt);
        s.anim = s.team === room.lastGoalTeam && !s.isGK ? 'celebrate' : 'idle';
        if (s.isGK) s.facing = s.team === 'home' ? 0 : Math.PI;
      } else {
        let tx = s.homeX;
        let tz = s.homeZ;
        if (s.slotId === 'home_10') {
          tx = 0;
          tz = concedingTeam === 'home' ? -1.4 : -6.5;
        } else if (s.slotId === 'away_9') {
          tx = 0;
          tz = concedingTeam === 'away' ? 1.4 : 6.5;
        }
        const dx = tx - s.x;
        const dz = tz - s.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.55) {
          const spd = Math.min(5.6, dist * 2.1);
          s.vx = (dx / dist) * spd;
          s.vz = (dz / dist) * spd;
          s.x += s.vx * dt;
          s.z += s.vz * dt;
          s.anim = 'locomotion';
          s.facing = s.isGK ? (s.team === 'home' ? 0 : Math.PI) : Math.atan2(dx, dz);
        } else {
          s.vx = 0;
          s.vz = 0;
          s.anim = 'idle';
          s.facing = s.team === 'home' ? 0 : Math.PI;
        }
      }
    }
    if (room.phaseTimer <= 0) {
      resetRoomKickoff(room, concedingTeam, true);
    }
    return;
  }

  if (room.phase === 'playing') {
    room.clockSec += dt;
    if (room.clockSec >= room.matchDurationSec) {
      room.phase = 'ended';
      room.bannerText = 'MAÇ SONA ERDİ';
      broadcastRoom(room, { type: 'event', kind: 'whistle', x: 0, y: 0, z: 0 });
      return;
    }
  }

  const b = room.ball;
  if (b.pickupLock > 0) b.pickupLock -= dt;

  // Pick single closest active outfield bot per team to press the ball (prevents bunching!)
  let homeChaser: ServerPlayerSlot | null = null;
  let awayChaser: ServerPlayerSlot | null = null;
  let homeBest = Infinity;
  let awayBest = Infinity;

  for (const s of room.slots) {
    if (!isSlotActive(room, s) || s.client !== null || s.isGK) continue;
    const d = Math.hypot(s.x - b.x, s.z - b.z);
    if (s.team === 'home' && d < homeBest) {
      homeBest = d;
      homeChaser = s;
    }
    if (s.team === 'away' && d < awayBest) {
      awayBest = d;
      awayChaser = s;
    }
  }

  for (const s of room.slots) {
    if (!isSlotActive(room, s)) {
      s.vx = 0;
      s.vz = 0;
      continue;
    }
    if (s.client !== null) continue;

    if (s.isGK) {
      const gz = s.team === 'home' ? -PITCH.halfLength + 1.5 : PITCH.halfLength - 1.5;
      const attackDir = s.team === 'home' ? 1 : -1;
      if (b.ownerSlotId === s.slotId && s.kickCooldown <= 0) {
        handleAction(room, s, {
          type: 'action',
          kind: 'pass',
          dirX: (Math.random() - 0.5) * 0.5,
          dirZ: attackDir,
          power: 0.78,
          loft: true,
        });
        continue;
      }
      const distFromGoal = Math.abs(b.z - gz);
      const baseStepOut = clamp((19 - distFromGoal) * 0.22, 0, 3.4);
      const ownerIsOpp = b.ownerSlotId !== null && !b.ownerSlotId.startsWith(s.team);
      const wave =
        distFromGoal < 12.5 && (!b.ownerSlotId || ownerIsOpp)
          ? Math.max(0, Math.sin(Date.now() * 0.00115 + (s.team === 'home' ? 0 : 2.1))) * 1.6
          : 0;
      const tz = gz + attackDir * clamp(baseStepOut + wave, 0, 5.0);
      const tx = clamp(b.x * 0.65, -PITCH.goalWidth * 0.44, PITCH.goalWidth * 0.44);
      s.vx = clamp((tx - s.x) * 4.4, -7.4, 7.4);
      s.vz = clamp((tz - s.z) * 3.5, -4.4, 4.4);
      s.x += s.vx * dt;
      s.z += s.vz * dt;
      // GK always faces straight downfield parallel to the goal line
      s.facing = s.team === 'home' ? 0 : Math.PI;

      const d = Math.hypot(b.x - s.x, b.z - s.z);
      // Close-range auto-save when opposing ball carrier dribbles right up to GK
      if (ownerIsOpp && d < 1.62 && b.y < 1.95 && s.kickCooldown <= 0) {
        const prev = room.slots.find((o) => o.slotId === b.ownerSlotId);
        if (prev) prev.stunTimer = 0.65;
        b.ownerSlotId = s.slotId;
        b.lastTouchTeam = s.team;
        b.lastTouchName = s.name;
        b.pickupLock = 0.35;
        b.shotTimer = 0;
        s.anim = 'gkCatch';
        broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.42 });
        continue;
      }

      const speed = Math.hypot(b.vx, b.vy, b.vz);
      if (!b.ownerSlotId && d < 1.62 && b.y < 2.48 && b.pickupLock <= 0) {
        const isLiveShot = b.shotTimer > 0 && speed > 7.0;
        // Loose non-shot balls entering tight range are auto-collected cleanly
        if (!isLiveShot) {
          b.ownerSlotId = s.slotId;
          b.lastTouchTeam = s.team;
          b.lastTouchName = s.name;
          b.pickupLock = 0.35;
          b.shotTimer = 0;
          s.anim = 'gkCatch';
          broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.4 });
          continue;
        }
        const lateral = Math.abs(b.x - s.x);
        const powerShotBonusPenalty =
          speed > 44 ? 0.58 : speed > 34 ? clamp((speed - 33) / 14, 0, 0.44) : 0;
        const saveProb =
          speed < 16.5 && lateral < 1.25 && b.y < 1.85
            ? 0.96
            : clamp(
                0.88 -
                  clamp((b.y - 0.75) / 1.75, 0, 1) * 0.46 -
                  clamp((speed - 13) / 25, 0, 1) * 0.54 -
                  powerShotBonusPenalty -
                  clamp((lateral - 0.55) / 1.7, 0, 1) * 0.34 -
                  clamp((Math.abs(b.oy) - 8) / 22, 0, 1) * 0.22,
                0.02,
                0.96
              );
        if (Math.random() < saveProb) {
          b.vx = (Math.random() - 0.5) * 8;
          b.vy = 2.8;
          b.vz = attackDir * (9 + Math.random() * 5);
          b.ox = 0;
          b.oy = 0;
          b.oz = 0;
          b.pickupLock = 0.35;
          b.shotTimer = 0;
          b.lastTouchTeam = s.team;
          s.anim = 'gkCatch';
          broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.4 });
        } else {
          s.anim = b.x > s.x ? 'gkDiveRight' : 'gkDiveLeft';
          b.pickupLock = 0.45;
        }
      }
      continue;
    }

    const hasBall = b.ownerSlotId === s.slotId;
    const attackDir = s.team === 'home' ? 1 : -1;
    const oppGoalZ = s.team === 'home' ? PITCH.halfLength : -PITCH.halfLength;

    if (hasBall) {
      // Immediate pass to calling teammate!
      const callers = room.slots
        .filter((m) => m.team === s.team && m.slotId !== s.slotId && m.callPassTimer > 0 && isSlotActive(room, m))
        .sort((a, c) => a.callPassSeq - c.callPassSeq);
      if (callers.length > 0 && s.kickCooldown <= 0) {
        const target = callers[0];
        handleAction(room, s, {
          type: 'action',
          kind: 'pass',
          dirX: target.x - s.x,
          dirZ: target.z - s.z,
          power: 0.72,
          loft: Math.hypot(target.x - s.x, target.z - s.z) > 20,
        });
        continue;
      }

      const distG = Math.hypot(s.x, oppGoalZ - s.z);
      if (distG < 22 && s.kickCooldown <= 0) {
        handleAction(room, s, {
          type: 'action',
          kind: Math.random() > 0.45 ? 'shoot' : 'finesse',
          dirX: (Math.random() > 0.5 ? 1 : -1) * 2.2 - s.x,
          dirZ: oppGoalZ - s.z,
          power: 0.65 + Math.random() * 0.28,
          finesseQuality: 0.75,
        });
        continue;
      }

      const dx = -s.x * 0.25;
      const dz = oppGoalZ - s.z;
      const l = Math.hypot(dx, dz) || 1;
      s.vx = (dx / l) * 7.0;
      s.vz = (dz / l) * 7.0;
      s.facing = Math.atan2(dx, dz);
    } else if (s === homeChaser || s === awayChaser) {
      const dx = b.x - s.x;
      const dz = b.z - s.z;
      const l = Math.hypot(dx, dz) || 1;
      s.vx = (dx / l) * 7.3;
      s.vz = (dz / l) * 7.3;
      s.facing = Math.atan2(dx, dz);

      // More proactive NPC ball winning!
      if (b.ownerSlotId && !b.ownerSlotId.startsWith(s.team) && l < 1.55 && s.tackleCooldown <= 0) {
        const victim = room.slots.find((x) => x.slotId === b.ownerSlotId);
        if (victim && victim.stunTimer <= 0) {
          victim.stunTimer = 0.7;
          s.tackleCooldown = 0.9;
          s.anim = 'standingTackle';
          b.ownerSlotId = s.slotId;
          b.lastTouchTeam = s.team;
          b.lastTouchName = s.name;
          b.pickupLock = 0.25;
          broadcastRoom(room, { type: 'event', kind: 'tackle', x: b.x, y: b.y, z: b.z });
        }
      }
    } else {
      // Spread out evenly according to formation anchors!
      const tx = clamp(s.homeX + b.x * 0.28, -PITCH.halfWidth + 3, PITCH.halfWidth - 3);
      const tz = clamp(
        s.homeZ + b.z * 0.34 + (b.ownerSlotId?.startsWith(s.team) ? attackDir * 6.5 : -attackDir * 2.5),
        -PITCH.halfLength + 4,
        PITCH.halfLength - 4
      );
      const dx = tx - s.x;
      const dz = tz - s.z;
      const l = Math.hypot(dx, dz);
      if (l > 1.2) {
        s.vx = (dx / l) * 6.2;
        s.vz = (dz / l) * 6.2;
        s.facing = Math.atan2(dx, dz);
      } else {
        s.vx *= 0.85;
        s.vz *= 0.85;
        s.facing = Math.atan2(b.x - s.x, b.z - s.z);
      }
    }
    s.x = clamp(s.x + s.vx * dt, -PITCH.halfWidth - 2, PITCH.halfWidth + 2);
    s.z = clamp(s.z + s.vz * dt, -PITCH.halfLength - 1, PITCH.halfLength + 1);
    s.anim = Math.hypot(s.vx, s.vz) > 0.4 ? 'locomotion' : 'idle';
  }

  // Ball physics
  const R = PITCH.ballRadius;
  const owner = b.ownerSlotId ? room.slots.find((s) => s.slotId === b.ownerSlotId) : null;
  if (owner && isSlotActive(room, owner)) {
    const fX = Math.sin(owner.facing);
    const fZ = Math.cos(owner.facing);
    const dist = 0.6 + Math.min(0.26, Math.hypot(owner.vx, owner.vz) * 0.025);
    b.x += (owner.x + fX * dist - b.x) * Math.min(1, 20 * dt);
    b.z += (owner.z + fZ * dist - b.z) * Math.min(1, 20 * dt);
    b.y = R;
    b.vx = owner.vx;
    b.vy = 0;
    b.vz = owner.vz;

    // Auto-save if opposing ball carrier dribbles very close to an active GK (human or AI)
    if (!owner.isGK && b.pickupLock <= 0) {
      for (const gk of room.slots) {
        if (!gk.isGK || gk.team === owner.team || !isSlotActive(room, gk) || gk.kickCooldown > 0) continue;
        const d = Math.hypot(b.x - gk.x, b.z - gk.z);
        if (d < 1.62 && b.y < 1.95) {
          owner.stunTimer = 0.65;
          b.ownerSlotId = gk.slotId;
          b.lastTouchTeam = gk.team;
          b.lastTouchName = gk.name;
          b.pickupLock = 0.35;
          b.shotTimer = 0;
          gk.anim = 'gkCatch';
          broadcastRoom(room, { type: 'event', kind: 'kick', x: b.x, y: b.y, z: b.z, power: 0.42 });
          break;
        }
      }
    }
  } else {
    b.ownerSlotId = null;
    const inAir = b.y > R + 0.02;
    const isGlidingShot = inAir && b.shotTimer > 0;
    b.vy -= (isGlidingShot ? 8.95 : 9.81) * dt;
    const drag = inAir ? (isGlidingShot ? 0.13 : 0.18) : 0.92;
    b.vx *= Math.exp(-drag * dt);
    b.vz *= Math.exp(-drag * dt);
    b.vy *= Math.exp(-(isGlidingShot ? 0.08 : 0.12) * dt);

    if (inAir && b.ox * b.ox + b.oy * b.oy + b.oz * b.oz > 0.4) {
      const mx = b.oy * b.vz - b.oz * b.vy;
      const my = b.oz * b.vx - b.ox * b.vz;
      const mz = b.ox * b.vy - b.oy * b.vx;
      b.vx += mx * 0.025 * dt;
      b.vy += my * 0.025 * dt;
      b.vz += mz * 0.025 * dt;
      const decay = Math.exp(-0.52 * dt);
      b.ox *= decay;
      b.oy *= decay;
      b.oz *= decay;
    }

    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.z += b.vz * dt;

    if (b.y < R) {
      b.y = R;
      if (b.vy < -1.1) {
        b.vy = -b.vy * 0.62;
        b.vx *= 0.9;
        b.vz *= 0.9;
      } else {
        b.vy = 0;
        b.vx *= Math.exp(-0.85 * dt);
        b.vz *= Math.exp(-0.85 * dt);
      }
    }

    const halfGW = PITCH.goalWidth * 0.5;
    const gH = PITCH.goalHeight;

    // Goalposts & crossbar cylinder collisions
    for (const side of [-1, 1] as const) {
      const gz = side * PITCH.halfLength;
      for (const px of [-halfGW, halfGW]) {
        if (b.y < gH + R) {
          const dx = b.x - px;
          const dz = b.z - gz;
          const dist = Math.hypot(dx, dz);
          const minD = R + PITCH.postRadius;
          if (dist < minD && dist > 0.0001) {
            const nx = dx / dist;
            const nz = dz / dist;
            b.x = px + nx * minD;
            b.z = gz + nz * minD;
            const dot = b.vx * nx + b.vz * nz;
            if (dot < 0) {
              b.vx -= 1.78 * dot * nx;
              b.vz -= 1.78 * dot * nz;
              broadcastRoom(room, { type: 'event', kind: 'post', x: b.x, y: b.y, z: b.z });
            }
          }
        }
      }
      if (Math.abs(b.x) < halfGW + R) {
        const dy = b.y - gH;
        const dz = b.z - gz;
        const dist = Math.hypot(dy, dz);
        const minD = R + PITCH.postRadius;
        if (dist < minD && dist > 0.0001) {
          const ny = dy / dist;
          const nz = dz / dist;
          b.y = gH + ny * minD;
          b.z = gz + nz * minD;
          const dot = b.vy * ny + b.vz * nz;
          if (dot < 0) {
            b.vy -= 1.78 * dot * ny;
            b.vz -= 1.78 * dot * nz;
            broadcastRoom(room, { type: 'event', kind: 'post', x: b.x, y: b.y, z: b.z });
          }
        }
      }
    }

    if (Math.abs(b.x) < halfGW - R * 0.3 && b.y < gH - R * 0.15 && Math.abs(b.z) > PITCH.halfLength + R * 0.25) {
      const scoring: TeamId = b.z > 0 ? 'home' : 'away';
      if (scoring === 'home') room.homeScore++;
      else room.awayScore++;
      room.lastGoalTeam = scoring;
      room.lastGoalScorer = b.lastTouchTeam === scoring ? b.lastTouchName : scoring === 'home' ? 'Mavi' : 'Kırmızı';
      room.bannerText = 'GOL!';
      room.phase = 'goal';
      room.phaseTimer = 3.6;
      broadcastRoom(room, {
        type: 'event',
        kind: 'goal',
        x: b.x,
        y: b.y,
        z: b.z,
        team: scoring,
        scorer: room.lastGoalScorer,
      });
      return;
    }

    if (b.x > PITCH.halfWidth - R) {
      b.x = PITCH.halfWidth - R;
      b.vx = -Math.abs(b.vx) * 0.65;
    }
    if (b.x < -PITCH.halfWidth + R) {
      b.x = -PITCH.halfWidth + R;
      b.vx = Math.abs(b.vx) * 0.65;
    }
    if (Math.abs(b.x) >= halfGW) {
      if (b.z > PITCH.halfLength - R) {
        b.z = PITCH.halfLength - R;
        b.vz = -Math.abs(b.vz) * 0.68;
      }
      if (b.z < -PITCH.halfLength + R) {
        b.z = -PITCH.halfLength + R;
        b.vz = Math.abs(b.vz) * 0.68;
      }
    }

    if (b.shotTimer > 0) {
      b.shotTimer = Math.max(0, b.shotTimer - dt);
      if (b.y <= R + 0.08 && Math.hypot(b.vx, b.vy, b.vz) < 7.0) {
        b.shotTimer = 0;
      }
    }

    if (b.pickupLock <= 0 && b.y < 2.35) {
      const isLiveShot = b.shotTimer > 0 && Math.hypot(b.vx, b.vy, b.vz) > 7.0;
      let bestSlot: ServerPlayerSlot | null = null;
      let bestDist = Infinity;
      for (const s of room.slots) {
        if (!isSlotActive(room, s) || s.kickCooldown > 0 || s.stunTimer > 0) continue;
        // Live shots must go through GK save mechanics, never generic instant pickup!
        if (s.isGK && isLiveShot) continue;
        const maxY = s.isGK ? 2.35 : 1.68;
        if (b.y > maxY) continue;
        const reach = s.isGK ? 1.48 : 1.38;
        const d = Math.hypot(b.x - s.x, b.z - s.z);
        if (d < reach && d < bestDist) {
          bestDist = d;
          bestSlot = s;
        }
      }
      if (bestSlot) {
        b.ownerSlotId = bestSlot.slotId;
        b.shotTimer = 0;
        b.lastTouchTeam = bestSlot.team;
        b.lastTouchName = bestSlot.name;
        bestSlot.callPassTimer = 0;
      }
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/rooms', (_req, res) => {
    const list: MpRoomSummary[] = [];
    for (const room of rooms.values()) {
      const hc = humanCount(room);
      if (hc === 0) continue;
      list.push({
        code: room.code,
        humanCount: hc,
        maxPlayers: room.slots.length,
        phase: room.phase === 'ended' ? 'ended' : room.phase === 'lobby' ? 'lobby' : 'playing',
        homeScore: room.homeScore,
        awayScore: room.awayScore,
        timeOfDay: room.timeOfDay,
      });
    }
    res.json({ rooms: list });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    perMessageDeflate: false,
    maxPayload: 8192,
  });

  // Keep idle WebSocket connections alive through reverse proxies / mobile networks
  const keepAliveTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.ping();
        } catch {
          // ignore
        }
      }
    }
  }, 25000);
  wss.on('close', () => clearInterval(keepAliveTimer));

  wss.on('connection', (ws, req) => {
    // Disable Nagle's algorithm so small game state/ping packets send instantly!
    const sock = req.socket as { setNoDelay?: (b: boolean) => void };
    if (typeof sock?.setNoDelay === 'function') sock.setNoDelay(true);

    // Prevent aborted client sockets from crashing the entire Node process
    ws.on('error', () => {
      // handled cleanly in close handler
    });

    ws.on('message', (raw) => {
      let msg: ClientToServerMsg;
      try {
        msg = JSON.parse(String(raw)) as ClientToServerMsg;
      } catch {
        return;
      }

      const now = Date.now();
      const existing = socketMeta.get(ws);
      if (existing) {
        existing.lastSeenMs = now;
        if (now > existing.rateReset) {
          existing.rateCount = 0;
          existing.rateReset = now + 1000;
        }
        existing.rateCount++;
        if (existing.rateCount > 100) return;
      }

      if (msg.type === 'ping') {
        sendMsg(ws, { type: 'pong', t: Number(msg.t) || 0 });
        return;
      }

      if (msg.type === 'join') {
        if (existing) {
          const oldRoom = rooms.get(existing.roomCode);
          const oldSlot = oldRoom?.slots.find((s) => s.slotId === existing.slotId);
          if (oldSlot && oldSlot.client === ws) {
            oldSlot.client = null;
            oldSlot.name = oldSlot.defaultName;
          }
        }

        const code = sanitizeRoomCode(msg.roomCode);
        const name = sanitizePlayerName(msg.playerName);
        const role = sanitizeRole(msg.preferredRole);
        let room = rooms.get(code);
        if (!room) {
          room = createRoom(code, msg.timeOfDay === 'night' ? 'night' : 'day');
        }
        room.emptySinceMs = null;

        const slot = findFreeSlot(room, msg.preferredTeam || 'auto', role);
        if (!slot) {
          sendMsg(ws, { type: 'error', message: 'Bu oda tamamen dolu.' });
          return;
        }

        slot.client = ws;
        slot.name = name;
        room.slotsDirty = true;
        socketMeta.set(ws, {
          roomCode: code,
          slotId: slot.slotId,
          rateCount: 0,
          rateReset: now + 1000,
          lastSeenMs: now,
        });

        const slotsInfo: MpSlotInfo[] = room.slots.map((s) => ({
          slotId: s.slotId,
          team: s.team,
          role: s.role,
          number: s.number,
          name: s.name,
          isBot: s.client === null,
          active: isSlotActive(room, s),
        }));

        sendMsg(ws, {
          type: 'welcome',
          roomCode: room.code,
          assignedSlotId: slot.slotId,
          team: slot.team,
          role: slot.role,
          number: slot.number,
          playerName: name,
          timeOfDay: room.timeOfDay,
          matchDurationSec: room.matchDurationSec,
          settings: { ...room.settings },
          slots: slotsInfo,
        });
        return;
      }

      if (!existing) return;
      const room = rooms.get(existing.roomCode);
      if (!room) return;
      const slot = room.slots.find((s) => s.slotId === existing.slotId);
      if (!slot || slot.client !== ws) return;

      if (msg.type === 'settings') {
        if (typeof msg.fillOutfieldBots === 'boolean') {
          room.settings.fillOutfieldBots = msg.fillOutfieldBots;
          room.slotsDirty = true;
        }
        if (typeof msg.fillGkBots === 'boolean') {
          room.settings.fillGkBots = msg.fillGkBots;
          room.slotsDirty = true;
        }
      } else if (msg.type === 'startMatch') {
        if (room.phase === 'lobby' || room.phase === 'ended') {
          room.homeScore = 0;
          room.awayScore = 0;
          room.clockSec = 0;
          room.slotsDirty = true;
          resetRoomKickoff(room, 'home', true);
        }
      } else if (msg.type === 'input') {
        slot.x = clamp(msg.x, -PITCH.halfWidth - 2.2, PITCH.halfWidth + 2.2);
        slot.z = clamp(msg.z, -PITCH.halfLength - 1.2, PITCH.halfLength + 1.2);
        slot.vx = clamp(msg.vx, -14, 14);
        slot.vz = clamp(msg.vz, -14, 14);
        slot.facing = slot.isGK
          ? slot.team === 'home'
            ? 0
            : Math.PI
          : Number.isFinite(msg.facing)
            ? msg.facing
            : 0;
        slot.anim = ALLOWED_ANIMS.has(msg.anim) ? msg.anim : 'idle';
        slot.stamina = clamp(msg.stamina, 0, 1);
      } else if (msg.type === 'action') {
        handleAction(room, slot, msg);
      } else if (msg.type === 'leave') {
        slot.client = null;
        slot.name = slot.defaultName;
        room.slotsDirty = true;
        socketMeta.delete(ws);
        if (humanCount(room) === 0) {
          room.emptySinceMs = Date.now();
        }
      }
    });

    ws.on('close', () => {
      const meta = socketMeta.get(ws);
      if (!meta) return;
      const room = rooms.get(meta.roomCode);
      const slot = room?.slots.find((s) => s.slotId === meta.slotId);
      if (slot && slot.client === ws) {
        slot.client = null;
        slot.name = slot.defaultName;
        if (room) room.slotsDirty = true;
      }
      if (room && humanCount(room) === 0) {
        room.emptySinceMs = Date.now();
      }
    });
  });

  // Authoritative 60Hz simulation & ~28Hz broadcast ticker
  let lastTickMs = Date.now();
  setInterval(() => {
    const now = Date.now();
    const dt = Math.min(0.05, Math.max(0.005, (now - lastTickMs) / 1000));
    lastTickMs = now;

    for (const [code, room] of rooms.entries()) {
      const hc = humanCount(room);
      if (hc === 0) {
        if (room.emptySinceMs && now - room.emptySinceMs > 30000) {
          rooms.delete(code);
        }
        continue;
      }
      try {
        stepRoom(room, dt);
      } catch (err) {
        console.error(`Room ${code} step error:`, err);
        continue;
      }
      const sendInterval = room.phase === 'lobby' ? 160 : 40; // ~25Hz active play, ~6Hz lobby
      if (now - room.lastBroadcastMs >= sendInterval) {
        room.lastBroadcastMs = now;
        const includeSlots = room.phase === 'lobby' || room.slotsDirty;
        room.slotsDirty = false;
        broadcastRoom(room, {
          type: 'state',
          tick: room.tick,
          phase: room.phase,
          clockSec: r1(room.clockSec),
          homeScore: room.homeScore,
          awayScore: room.awayScore,
          bannerText: room.bannerText,
          lastGoalTeam: room.lastGoalTeam,
          lastGoalScorer: room.lastGoalScorer,
          settings: room.settings,
          ball: {
            x: r2(room.ball.x),
            y: r2(room.ball.y),
            z: r2(room.ball.z),
            vx: r1(room.ball.vx),
            vy: r1(room.ball.vy),
            vz: r1(room.ball.vz),
            ox: r1(room.ball.ox),
            oy: r1(room.ball.oy),
            oz: r1(room.ball.oz),
            ownerSlotId: room.ball.ownerSlotId,
          },
          players: room.slots
            .filter((s) => includeSlots || isSlotActive(room, s))
            .map((s) => ({
              slotId: s.slotId,
              x: r2(s.x),
              z: r2(s.z),
              vx: r1(s.vx),
              vz: r1(s.vz),
              facing: r2(s.facing),
              anim: s.anim,
              stamina: r2(s.stamina),
              callingPass: s.callPassTimer > 0,
              diveHeight: s.diveHeight,
            })),
          slots: includeSlots
            ? room.slots.map((s) => ({
                slotId: s.slotId,
                team: s.team,
                role: s.role,
                number: s.number,
                name: s.name,
                isBot: s.client === null,
                active: isSlotActive(room, s),
                callingPass: s.callPassTimer > 0,
              }))
            : [],
        });
      }
    }
  }, 16);

  if (IS_PROD) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Saha Pro server listening on http://localhost:${PORT}`);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
});

startServer();
