import React, { useEffect, useState } from 'react';
import {
  Bot,
  Camera,
  Eye,
  LogOut,
  Maximize2,
  Minimize2,
  Moon,
  Play,
  Shield,
  Sun,
  Trophy,
  User,
  Users,
} from 'lucide-react';
import {
  CameraMode,
  Difficulty,
  MatchMode,
  PersistentStats,
  PlayerRole,
  TeamId,
  TimeOfDay,
} from '../game/types';
import { MpRoomSettings, MpRoomSummary, MpSlotInfo } from '../game/mpProtocol';

export interface OnlineLobbyState {
  connected: boolean;
  roomCode: string;
  mySlotId: string;
  myTeam: TeamId;
  myRole: PlayerRole;
  settings: MpRoomSettings;
  slots: MpSlotInfo[];
  error?: string;
}

interface TitleScreenProps {
  mode: MatchMode;
  camera: CameraMode;
  timeOfDay: TimeOfDay;
  difficulty: Difficulty;
  soloRole: PlayerRole;
  stats: PersistentStats;
  lobby: OnlineLobbyState;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onModeChange: (m: MatchMode) => void;
  onCameraChange: (c: CameraMode) => void;
  onTimeChange: (t: TimeOfDay) => void;
  onDifficultyChange: (d: Difficulty) => void;
  onSoloRoleChange: (r: PlayerRole) => void;
  onStartSolo: () => void;
  onJoinRoom: (roomCode: string, playerName: string, team: TeamId | 'auto', role: PlayerRole) => void;
  onUpdateSettings: (patch: Partial<MpRoomSettings>) => void;
  onStartOnlineMatch: () => void;
  onLeaveRoom: () => void;
}

const ROLE_OPTIONS: { id: PlayerRole; short: string }[] = [
  { id: 'FW', short: 'FV' },
  { id: 'MF', short: 'OS' },
  { id: 'DF', short: 'DF' },
  { id: 'GK', short: 'KL' },
];

function slotRoleShort(r: PlayerRole): string {
  if (r === 'GK') return 'KL';
  if (r === 'DF') return 'DF';
  if (r === 'MF') return 'OS';
  return 'FV';
}

export const TitleScreen: React.FC<TitleScreenProps> = ({
  mode,
  camera,
  timeOfDay,
  difficulty,
  soloRole,
  stats,
  lobby,
  isFullscreen,
  onToggleFullscreen,
  onModeChange,
  onCameraChange,
  onTimeChange,
  onDifficultyChange,
  onSoloRoleChange,
  onStartSolo,
  onJoinRoom,
  onUpdateSettings,
  onStartOnlineMatch,
  onLeaveRoom,
}) => {
  const [tab, setTab] = useState<'solo' | 'online'>('solo');
  const [playerName, setPlayerName] = useState('Oyuncu');
  const [roomCode, setRoomCode] = useState('SAHA1');
  const [prefTeam, setPrefTeam] = useState<TeamId | 'auto'>('auto');
  const [onlineRole, setOnlineRole] = useState<PlayerRole>('FW');
  const [activeRooms, setActiveRooms] = useState<MpRoomSummary[]>([]);

  useEffect(() => {
    if (tab !== 'online' || lobby.connected) return;
    let alive = true;
    const fetchRooms = async () => {
      try {
        const res = await fetch('/api/rooms');
        if (!res.ok) return;
        const data = (await res.json()) as { rooms?: MpRoomSummary[] };
        if (alive && Array.isArray(data.rooms)) setActiveRooms(data.rooms);
      } catch {
        // ignore network hiccup
      }
    };
    fetchRooms();
    const id = window.setInterval(fetchRooms, 4000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [tab, lobby.connected]);

  const segBtn = (active: boolean) =>
    `flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded min-h-[34px] whitespace-nowrap shrink-0 ${
      active ? 'bg-emerald-500 text-slate-950' : 'text-white/80 hover:bg-white/10'
    }`;

  return (
    <div className="fixed inset-0 z-30 flex flex-col justify-between p-3 sm:p-5 pl-safe pr-safe pt-safe pb-safe">
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, rgba(6,14,10,0.45) 0%, rgba(6,14,10,0.12) 45%, rgba(6,14,10,0.78) 100%)',
        }}
      />

      {/* Compact Top Header */}
      <div className="relative z-10 flex items-center justify-between gap-2">
        <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          Saha Pro
        </h1>
        <div className="flex items-center gap-1.5">
          {stats.matchesPlayed > 0 && (
            <div
              className="flex h-8 items-center gap-2 rounded-md border border-white/15 px-2 font-mono-num text-[11px] font-bold text-white/90"
              style={{ backgroundColor: 'rgba(10,18,15,0.78)' }}
            >
              <span className="flex items-center gap-1 text-amber-300">
                <Trophy className="h-3 w-3" />
                {stats.wins}
              </span>
              <span className="text-white/30">|</span>
              <span>{stats.goalsScored} G</span>
            </div>
          )}
          <button
            type="button"
            onClick={onToggleFullscreen}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-white/15 text-white hover:bg-white/15"
            style={{ backgroundColor: 'rgba(10,18,15,0.8)' }}
            aria-label="Tam Ekran"
            title="Tam Ekran"
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4 text-amber-300" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {/* Compact Bottom-Centered / Right Panel */}
      <div className="relative z-10 flex justify-center sm:justify-end">
        <div
          className="flex w-full max-w-[360px] flex-col gap-2.5 rounded-lg border border-white/15 p-3"
          style={{ backgroundColor: 'rgba(10,18,15,0.9)' }}
        >
          {!lobby.connected && (
            <div className="grid grid-cols-2 gap-1 rounded bg-white/10 p-1">
              <button type="button" onClick={() => setTab('solo')} className={segBtn(tab === 'solo')}>
                <User className="h-3.5 w-3.5" />
                Solo
              </button>
              <button
                type="button"
                onClick={() => setTab('online')}
                className={segBtn(tab === 'online')}
              >
                <Users className="h-3.5 w-3.5" />
                Online
              </button>
            </div>
          )}

          {/* Camera & Time icon bar */}
          <div className="grid grid-cols-2 gap-2">
            <div className="grid grid-cols-2 gap-1 rounded bg-white/10 p-1">
              <button
                type="button"
                onClick={() => onCameraChange('third')}
                className={segBtn(camera === 'third')}
                aria-label="3. Şahıs"
              >
                <Camera className="h-3.5 w-3.5" />
                3P
              </button>
              <button
                type="button"
                onClick={() => onCameraChange('first')}
                className={segBtn(camera === 'first')}
                aria-label="1. Şahıs"
              >
                <Eye className="h-3.5 w-3.5" />
                1P
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1 rounded bg-white/10 p-1">
              <button
                type="button"
                onClick={() => onTimeChange('day')}
                className={segBtn(timeOfDay === 'day')}
                aria-label="Gündüz"
              >
                <Sun className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onTimeChange('night')}
                className={segBtn(timeOfDay === 'night')}
                aria-label="Gece"
              >
                <Moon className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {tab === 'solo' && !lobby.connected && (
            <>
              <div className="grid grid-cols-4 gap-1 rounded bg-white/10 p-1">
                {ROLE_OPTIONS.map((ro) => (
                  <button
                    key={ro.id}
                    type="button"
                    onClick={() => onSoloRoleChange(ro.id)}
                    className={segBtn(soloRole === ro.id)}
                  >
                    {ro.short}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-1 rounded bg-white/10 p-1">
                <button
                  type="button"
                  onClick={() => onModeChange('5v5')}
                  className={segBtn(mode === '5v5')}
                >
                  5v5
                </button>
                <button
                  type="button"
                  onClick={() => onModeChange('7v7')}
                  className={segBtn(mode === '7v7')}
                >
                  7v7
                </button>
                <button
                  type="button"
                  onClick={() => onModeChange('practice')}
                  className={segBtn(mode === 'practice')}
                >
                  Ant
                </button>
              </div>

              {mode !== 'practice' && (
                <div className="grid grid-cols-3 gap-1 rounded bg-white/10 p-1">
                  <button
                    type="button"
                    onClick={() => onDifficultyChange('easy')}
                    className={segBtn(difficulty === 'easy')}
                  >
                    Kolay
                  </button>
                  <button
                    type="button"
                    onClick={() => onDifficultyChange('medium')}
                    className={segBtn(difficulty === 'medium')}
                  >
                    Orta
                  </button>
                  <button
                    type="button"
                    onClick={() => onDifficultyChange('pro')}
                    className={segBtn(difficulty === 'pro')}
                  >
                    Pro
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={onStartSolo}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-md bg-emerald-500 font-display text-lg font-extrabold tracking-wide text-slate-950 hover:bg-emerald-400"
              >
                <Play className="h-4 w-4 fill-current" />
                {mode === 'practice' ? 'ANTRENMAN' : 'BAŞLA'}
              </button>
            </>
          )}

          {tab === 'online' && !lobby.connected && (
            <div className="flex flex-col gap-2">
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  maxLength={14}
                  value={playerName}
                  onChange={(e) => setPlayerName(e.target.value)}
                  className="h-9 rounded border border-white/15 bg-black/45 px-2.5 text-xs font-semibold text-white outline-none focus:border-emerald-400"
                  placeholder="Ad"
                />
                <input
                  type="text"
                  maxLength={8}
                  value={roomCode}
                  onChange={(e) =>
                    setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                  }
                  className="h-9 rounded border border-white/15 bg-black/45 px-2.5 font-mono-num text-xs font-bold text-white outline-none focus:border-emerald-400"
                  placeholder="SAHA1"
                />
              </div>

              <div className="grid grid-cols-4 gap-1 rounded bg-white/10 p-1">
                {ROLE_OPTIONS.map((ro) => (
                  <button
                    key={ro.id}
                    type="button"
                    onClick={() => setOnlineRole(ro.id)}
                    className={segBtn(onlineRole === ro.id)}
                  >
                    {ro.short}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-1 rounded bg-white/10 p-1">
                <button
                  type="button"
                  onClick={() => setPrefTeam('auto')}
                  className={segBtn(prefTeam === 'auto')}
                >
                  Oto
                </button>
                <button
                  type="button"
                  onClick={() => setPrefTeam('home')}
                  className={segBtn(prefTeam === 'home')}
                >
                  Mavi
                </button>
                <button
                  type="button"
                  onClick={() => setPrefTeam('away')}
                  className={segBtn(prefTeam === 'away')}
                >
                  Kırm
                </button>
              </div>

              {activeRooms.length > 0 && (
                <div className="flex flex-wrap gap-1 border-t border-white/10 pt-1.5">
                  {activeRooms.map((r) => (
                    <button
                      key={r.code}
                      type="button"
                      onClick={() => onJoinRoom(r.code, playerName, prefTeam, onlineRole)}
                      className="flex items-center gap-1 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] font-mono-num text-white hover:bg-white/15"
                    >
                      <span className="font-bold text-emerald-300">{r.code}</span>
                      <span className="text-white/50">
                        {r.humanCount}/{r.maxPlayers}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {lobby.error && <div className="text-[11px] font-semibold text-red-400">{lobby.error}</div>}

              <button
                type="button"
                onClick={() =>
                  onJoinRoom(roomCode || 'SAHA1', playerName || 'Oyuncu', prefTeam, onlineRole)
                }
                className="flex h-11 w-full items-center justify-center gap-2 rounded-md bg-sky-500 font-display text-lg font-extrabold tracking-wide text-slate-950 hover:bg-sky-400"
              >
                <Users className="h-4 w-4" />
                KATIL
              </button>
            </div>
          )}

          {lobby.connected && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
                <div className="flex items-center gap-2">
                  <span className="font-mono-num text-base font-bold text-emerald-400">
                    {lobby.roomCode}
                  </span>
                  <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono-num text-[10px] font-bold text-amber-300">
                    {slotRoleShort(lobby.myRole)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onLeaveRoom}
                  className="flex h-8 w-8 items-center justify-center rounded border border-white/15 text-red-300 hover:bg-white/10"
                  aria-label="Ayrıl"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ fillOutfieldBots: !lobby.settings.fillOutfieldBots })
                  }
                  className={`flex items-center justify-center gap-1.5 rounded border px-2 py-1.5 text-[11px] font-bold ${
                    lobby.settings.fillOutfieldBots
                      ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                      : 'border-white/15 bg-white/5 text-white/65'
                  }`}
                >
                  <Bot className="h-3.5 w-3.5" />
                  Saha Bot
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ fillGkBots: !lobby.settings.fillGkBots })
                  }
                  className={`flex items-center justify-center gap-1.5 rounded border px-2 py-1.5 text-[11px] font-bold ${
                    lobby.settings.fillGkBots
                      ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                      : 'border-white/15 bg-white/5 text-white/65'
                  }`}
                >
                  <Shield className="h-3.5 w-3.5" />
                  KL Bot
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                <div className="flex flex-col gap-0.5">
                  <div className="font-display text-xs font-bold text-blue-400">MAVİ</div>
                  {lobby.slots
                    .filter((s) => s.team === 'home')
                    .map((s) => (
                      <div
                        key={s.slotId}
                        className={`flex items-center justify-between rounded px-1.5 py-0.5 ${
                          s.isYou
                            ? 'border border-emerald-400/60 bg-emerald-500/20 text-white font-semibold'
                            : s.active
                              ? 'bg-white/10 text-white/85'
                              : 'bg-white/5 text-white/30'
                        }`}
                      >
                        <span className="truncate">
                          {slotRoleShort(s.role)} {s.name}
                        </span>
                      </div>
                    ))}
                </div>
                <div className="flex flex-col gap-0.5">
                  <div className="font-display text-xs font-bold text-red-400">KIRM</div>
                  {lobby.slots
                    .filter((s) => s.team === 'away')
                    .map((s) => (
                      <div
                        key={s.slotId}
                        className={`flex items-center justify-between rounded px-1.5 py-0.5 ${
                          s.isYou
                            ? 'border border-emerald-400/60 bg-emerald-500/20 text-white font-semibold'
                            : s.active
                              ? 'bg-white/10 text-white/85'
                              : 'bg-white/5 text-white/30'
                        }`}
                      >
                        <span className="truncate">
                          {slotRoleShort(s.role)} {s.name}
                        </span>
                      </div>
                    ))}
                </div>
              </div>

              <button
                type="button"
                onClick={onStartOnlineMatch}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-md bg-emerald-500 font-display text-lg font-extrabold tracking-wide text-slate-950 hover:bg-emerald-400"
              >
                <Play className="h-4 w-4 fill-current" />
                BAŞLA
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
