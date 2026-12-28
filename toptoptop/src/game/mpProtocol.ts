import { AnimState, DiveHeight, PlayerRole, TeamId, TimeOfDay } from './types';

export interface MpSlotInfo {
  slotId: string;
  team: TeamId;
  role: PlayerRole;
  number: number;
  name: string;
  isBot: boolean;
  active: boolean; // false when bot slot is disabled by room host
  isYou?: boolean;
  callingPass?: boolean;
}

export interface MpPlayerState {
  slotId: string;
  x: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;
  anim: AnimState;
  stamina: number;
  callingPass: boolean;
  diveHeight?: DiveHeight;
}

export interface MpBallState {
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
}

export interface MpRoomSettings {
  fillOutfieldBots: boolean;
  fillGkBots: boolean;
}

export interface MpRoomSummary {
  code: string;
  humanCount: number;
  maxPlayers: number;
  phase: 'lobby' | 'playing' | 'ended';
  homeScore: number;
  awayScore: number;
  timeOfDay: TimeOfDay;
}

export interface MpStateSnapshot {
  type: 'state';
  tick: number;
  phase: 'lobby' | 'kickoff' | 'playing' | 'goal' | 'ended';
  clockSec: number;
  homeScore: number;
  awayScore: number;
  bannerText: string;
  lastGoalTeam: TeamId | null;
  lastGoalScorer: string;
  settings: MpRoomSettings;
  ball: MpBallState;
  players: MpPlayerState[];
  slots: MpSlotInfo[];
}

export interface MpWelcomeMessage {
  type: 'welcome';
  roomCode: string;
  assignedSlotId: string;
  team: TeamId;
  role: PlayerRole;
  number: number;
  playerName: string;
  timeOfDay: TimeOfDay;
  matchDurationSec: number;
  settings: MpRoomSettings;
  slots: MpSlotInfo[];
}

export interface MpEventMessage {
  type: 'event';
  kind: 'kick' | 'pass' | 'tackle' | 'post' | 'goal' | 'whistle' | 'callPass';
  x: number;
  y: number;
  z: number;
  power?: number;
  team?: TeamId;
  scorer?: string;
}

export interface MpPongMessage {
  type: 'pong';
  t: number;
}

export interface MpErrorMessage {
  type: 'error';
  message: string;
}

export type ServerToClientMsg =
  | MpWelcomeMessage
  | MpStateSnapshot
  | MpEventMessage
  | MpPongMessage
  | MpErrorMessage;

export type ClientToServerMsg =
  | {
      type: 'join';
      roomCode: string;
      playerName: string;
      preferredTeam?: TeamId | 'auto';
      preferredRole?: PlayerRole;
      timeOfDay?: TimeOfDay;
    }
  | {
      type: 'settings';
      fillOutfieldBots?: boolean;
      fillGkBots?: boolean;
    }
  | {
      type: 'startMatch';
    }
  | {
      type: 'ping';
      t: number;
    }
  | {
      type: 'input';
      x: number;
      z: number;
      vx: number;
      vz: number;
      facing: number;
      anim: AnimState;
      stamina: number;
    }
  | {
      type: 'action';
      kind:
        | 'shoot'
        | 'finesse'
        | 'lob'
        | 'power'
        | 'pass'
        | 'through'
        | 'tackle'
        | 'slide'
        | 'skill'
        | 'callPass'
        | 'gkDiveLeft'
        | 'gkDiveRight'
        | 'gkRush'
        | 'gkPunt';
      dirX: number;
      dirZ: number;
      power: number;
      loft?: boolean;
      finesseQuality?: number; // 0 (terrible) .. 1 (perfect green sweet spot)
      finesseLate?: boolean; // true = released past green (too high/over)
      finesseRed?: boolean; // true = released inside red zone (wrong-way curve / spray)
      diveHeight?: DiveHeight; // low | mid | high for 6-direction GK dives
    }
  | {
      type: 'leave';
    };

export function sanitizeRoomCode(raw: string): string {
  const cleaned = String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  return cleaned.length >= 3 ? cleaned : 'SAHA1';
}

export function sanitizePlayerName(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/[<>"'&]/g, '')
    .trim()
    .slice(0, 14);
  return cleaned.length >= 2 ? cleaned : 'Oyuncu';
}

export function sanitizeRole(raw: unknown): PlayerRole {
  if (raw === 'GK' || raw === 'DF' || raw === 'MF' || raw === 'FW') return raw;
  return 'FW';
}

export interface SolvedShot {
  nx: number;
  nz: number;
  vy: number;
}

/**
 * Computes exact initial launch direction & vertical velocity for a dipping,
 * curving airborne shot so it soars high above the keeper and drops accurately
 * into (targetX, targetY, targetZ) under the crossbar and inside the posts.
 */
export function solveDippingShot(
  startX: number,
  startY: number,
  startZ: number,
  targetX: number,
  targetY: number,
  targetZ: number,
  speed: number,
  topspin: number,
  spinY: number
): SolvedShot {
  const dirSignZ = targetZ >= startZ ? 1 : -1;
  const dist0 = Math.hypot(targetX - startX, targetZ - startZ) || 1;
  let aimX = targetX;
  let vy = 9.0;

  const gBase = 8.95;
  const dragH = 0.13;
  const dragY = 0.08;
  const spinDecay = 0.52;
  const magnus = 0.025;
  const dt = 0.025;

  const sim = (tryAimX: number, tryVy: number): { x: number; y: number } => {
    const dx = tryAimX - startX;
    const dz = targetZ - startZ;
    const dl = Math.hypot(dx, dz) || 1;
    const nnx = dx / dl;
    const nnz = dz / dl;
    let x = startX;
    let y = startY;
    let z = startZ;
    let vx = nnx * speed;
    let vz = nnz * speed;
    let cvy = tryVy;
    let ox = nnz * topspin;
    let oy = spinY;
    let oz = -nnx * topspin;
    const maxT = Math.min(2.4, (dist0 / Math.max(8, speed)) * 1.9 + 0.35);
    const eH = Math.exp(-dragH * dt);
    const eY = Math.exp(-dragY * dt);
    const eS = Math.exp(-spinDecay * dt);

    for (let t = 0; t < maxT; t += dt) {
      cvy -= gBase * dt;
      vx *= eH;
      vz *= eH;
      cvy *= eY;
      const mx = oy * vz - oz * cvy;
      const my = oz * vx - ox * vz;
      const mz = ox * cvy - oy * vx;
      vx += mx * magnus * dt;
      cvy += my * magnus * dt;
      vz += mz * magnus * dt;
      ox *= eS;
      oy *= eS;
      oz *= eS;
      const prevZ = z;
      x += vx * dt;
      y += cvy * dt;
      z += vz * dt;
      if ((dirSignZ > 0 && z >= targetZ) || (dirSignZ < 0 && z <= targetZ)) {
        const frac = (targetZ - prevZ) / (z - prevZ || 1e-6);
        return { x: x - vx * dt * (1 - frac), y: y - cvy * dt * (1 - frac) };
      }
    }
    return { x, y };
  };

  // Refine outward X lead (for Plase curl) and vertical launch vy in 5 fast passes (~0.02ms total)
  for (let i = 0; i < 6; i++) {
    const res = sim(aimX, vy);
    const errX = targetX - res.x;
    const errY = targetY - res.y;
    aimX += errX * 0.85;
    const tApprox = Math.max(0.24, dist0 / Math.max(10, speed));
    vy += (errY / tApprox) * 0.9;
    if (vy < 0.8) vy = 0.8;
    if (vy > 22) vy = 22;
  }

  const dx = aimX - startX;
  const dz = targetZ - startZ;
  const dl = Math.hypot(dx, dz) || 1;
  return { nx: dx / dl, nz: dz / dl, vy };
}
