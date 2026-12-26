import { useState, useEffect, useRef, useCallback } from "react";
import { fetchMatchplay } from "@/lib/api";
import { TournamentWithCoords } from "@/lib/matchplay";
import { PersistentCache } from "@/lib/persistentCache";

const CYCLE_DURATION_MS = 30_000;
const PROFILE_TTL_MS = 24 * 60 * 60 * 1000;

export interface SpotlightMatch {
  playerNames: string[];
  roundName: string;
  isActive: boolean;
}

export interface SpotlightPlayer {
  name: string;
  ifpaId: number | null;
  avatar: string | null;
  worldRank: number | null;
  countryRank: number | null;
  stateRank: number | null;
  country: string | null;
  profileUrl: string | null;
  tournamentPosition: number;
  tournament: TournamentWithCoords;
  activeMatches: SpotlightMatch[];
  activeRoundName: string | null;
}

// Just the fields the spotlight uses, to keep localStorage small
interface UserProfile {
  avatar: string | null;
  flag: string | null;
  ifpaId: number | null;
  worldRank: number | null;
  countryRank: number | null;
  stateRank: number | null;
  countryCode: string | null;
}

const profileCache = new PersistentCache<UserProfile>("mapblitz:profiles", 500);

async function fetchUserProfile(userId: number): Promise<UserProfile | null> {
  const cached = profileCache.get(String(userId));
  if (cached) return cached;

  const json = await fetchMatchplay(`users/${userId}`);
  if (!json) return null;

  const profile: UserProfile = {
    avatar: json.user?.avatar ?? null,
    flag: json.user?.flag ?? null,
    ifpaId: json.ifpa?.ifpaId ?? null,
    worldRank: json.ifpa?.rank ?? null,
    countryRank: json.ifpa?.countryRank ?? null,
    stateRank: json.ifpa?.stateRank ?? null,
    countryCode: json.ifpa?.countryCode ?? null,
  };
  profileCache.set(String(userId), profile, PROFILE_TTL_MS);
  return profile;
}

async function fetchIfpaAvatar(ifpaId: number): Promise<string | null> {
  // IFPA profile images follow a known URL pattern
  const url = `https://www.ifpapinball.com/images/profiles/players/${ifpaId}.jpg`;
  try {
    // Verify the image actually exists with a HEAD-like check via image preload
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(url);
      img.onerror = () => resolve(null);
      img.src = url;
      // Timeout after 3 seconds
      setTimeout(() => resolve(null), 3000);
    });
  } catch {
    return null;
  }
}

function scorePlayer(avatar: string | null, worldRank: number | null): number {
  let score = 0;
  if (avatar) score += 100;                          // strong bonus for having a picture
  if (worldRank && worldRank > 0) score += Math.max(0, 500 - worldRank); // higher rank = better score
  return score;
}

async function fetchActiveMatches(tournamentId: number, allPlayers: Array<{ playerId: number; name: string }>): Promise<{ matches: SpotlightMatch[]; roundName: string | null }> {
  try {
    const [roundsJson, gamesJson] = await Promise.all([
      fetchMatchplay(`tournaments/${tournamentId}/rounds`),
      fetchMatchplay(`tournaments/${tournamentId}/games`),
    ]);

    if (!roundsJson || !gamesJson) return { matches: [], roundName: null };

    const rounds = roundsJson.data ?? [];
    const activeRound = rounds.find((r: { status: string }) => r.status === "started");
    if (!activeRound) return { matches: [], roundName: null };

    const games = (gamesJson.data ?? []).filter(
      (g: { roundId: number; status: string }) => g.roundId === activeRound.roundId
    );

    const playerMap = new Map(allPlayers.map(p => [p.playerId, p.name]));

    const matches: SpotlightMatch[] = games.slice(0, 3).map((g: { playerIds: number[]; status: string }) => ({
      playerNames: g.playerIds.map(id => playerMap.get(id) ?? `Player ${id}`),
      roundName: activeRound.name,
      isActive: g.status !== "completed",
    }));

    return { matches, roundName: activeRound.name };
  } catch {
    return { matches: [], roundName: null };
  }
}

async function fetchTournamentTopPlayer(tournament: TournamentWithCoords): Promise<SpotlightPlayer | null> {
  const emptyResult = (extra?: Partial<SpotlightPlayer>): SpotlightPlayer => ({
    name: "Tournament Player",
    ifpaId: null,
    avatar: null,
    worldRank: null,
    countryRank: null,
    stateRank: null,
    country: null,
    profileUrl: null,
    tournamentPosition: 1,
    tournament,
    activeMatches: [],
    activeRoundName: null,
    ...extra,
  });

  try {
    const tJson = await fetchMatchplay(`tournaments/${tournament.tournamentId}`);
    if (!tJson) return emptyResult();

    const allPlayers: Array<{
      playerId: number;
      name: string;
      ifpaId: number | null;
      claimedBy: number | null;
    }> = tJson.data?.players ?? [];

    if (allPlayers.length === 0) return emptyResult();

    // Fetch active matches in parallel with player profiles
    const matchPromise = fetchActiveMatches(tournament.tournamentId, allPlayers);

    // Prefer players with claimed accounts
    const claimed = allPlayers.filter(p => p.claimedBy != null);
    const candidates = claimed.length > 0 ? claimed : allPlayers;
    const shuffled = [...candidates].sort(() => Math.random() - 0.5);
    const batch = shuffled.slice(0, 6);

    const [profiles, matchData] = await Promise.all([
      Promise.all(
        batch.map(async (p) => {
          if (!p.claimedBy) return { player: p, profile: null };
          try {
            const profile = await fetchUserProfile(p.claimedBy);
            return { player: p, profile };
          } catch {
            return { player: p, profile: null };
          }
        })
      ),
      matchPromise,
    ]);

    const scored = await Promise.all(
      profiles.map(async ({ player, profile }) => {
        let avatar = profile?.avatar ?? null;
        const worldRank = profile?.worldRank ?? null;
        const countryRank = profile?.countryRank ?? null;
        const stateRank = profile?.stateRank ?? null;
        const country = profile?.countryCode ?? profile?.flag ?? null;

        const ifpaId = player.ifpaId || profile?.ifpaId;
        if (!avatar && ifpaId) {
          avatar = await fetchIfpaAvatar(ifpaId);
        }

        return {
          player,
          avatar,
          worldRank,
          countryRank,
          stateRank,
          country,
          score: scorePlayer(avatar, worldRank),
        };
      })
    );

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];
    const position = allPlayers.findIndex(p => p.playerId === best.player.playerId) + 1;

    return {
      name: best.player.name ?? "Unknown Player",
      ifpaId: best.player.ifpaId ?? null,
      avatar: best.avatar,
      worldRank: best.worldRank,
      countryRank: best.countryRank,
      stateRank: best.stateRank,
      country: best.country,
      profileUrl: best.player.ifpaId ? `https://www.ifpapinball.com/players/view.php?p=${best.player.ifpaId}` : null,
      tournamentPosition: position,
      tournament,
      activeMatches: matchData.matches,
      activeRoundName: matchData.roundName,
    };
  } catch {
    return null;
  }
}

export function useIdleSpotlight(
  tournaments: TournamentWithCoords[],
  isActive: boolean,
  onFocusTournament: (id: number, lat: number, lng: number) => void,
) {
  const [spotlight, setSpotlight] = useState<SpotlightPlayer | null>(null);
  const [progress, setProgress] = useState(0); // 0–100
  const indexRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const progressRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startTimeRef = useRef<number>(0);

  const clearTimers = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (progressRef.current) clearInterval(progressRef.current);
    timerRef.current = null;
    progressRef.current = null;
  }, []);

  const runCycle = useCallback(async (tourns: TournamentWithCoords[]) => {
    if (tourns.length === 0) return;
    const t = tourns[indexRef.current % tourns.length];
    indexRef.current++;

    // Zoom map
    onFocusTournament(t.tournamentId, t.lat, t.lng);

    // Clear previous spotlight while loading
    setSpotlight(null);
    setProgress(0);
    startTimeRef.current = Date.now();

    // Fetch player data
    const player = await fetchTournamentTopPlayer(t);
    setSpotlight(player);

    // Start progress bar
    if (progressRef.current) clearInterval(progressRef.current);
    progressRef.current = setInterval(() => {
      const elapsed = Date.now() - startTimeRef.current;
      setProgress(Math.min((elapsed / CYCLE_DURATION_MS) * 100, 100));
    }, 200);
  }, [onFocusTournament]);

  const wasActiveRef = useRef(false);

  useEffect(() => {
    if (!isActive) {
      wasActiveRef.current = false;
      clearTimers();
      setSpotlight(null);
      setProgress(0);
      return;
    }

    const validTourns = tournaments.filter(t => t.status === "started");
    if (validTourns.length === 0) return;

    // Only reset index when first activating, not on subsequent tournament refreshes
    if (!wasActiveRef.current) {
      indexRef.current = 0;
      wasActiveRef.current = true;
      runCycle(validTourns);
    }

    // Always restart the interval so it references the latest tournament list
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      runCycle(validTourns);
    }, CYCLE_DURATION_MS);

    return clearTimers;
  }, [isActive, tournaments, runCycle, clearTimers]);

  return { spotlight, progress };
}
