import { matchplayUrl } from "@/lib/api";
import { PersistentCache } from "@/lib/persistentCache";

export interface Tournament {
  tournamentId: number;
  name: string;
  status: string;
  type: string;
  startUtc: string;
  startLocal: string;
  endUtc: string | null;
  completedAt: string | null;
  organizerId: number;
  locationId: number | null;
  seriesId: number | null;
  description: string | null;
  timezone: string;
  organizer: {
    userId: number;
    name: string;
    ifpaId: number | null;
    location: string;
    avatar: string | null;
    flag: string | null;
  };
  location: {
    locationId: number;
    name: string;
    address: string | null;
    lat: number | null;
    lng: number | null;
  } | null;
}

export interface TournamentWithCoords extends Tournament {
  lat: number;
  lng: number;
}

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

// Saved in localStorage so a reload doesn't look up every address again
const geocodeCache = new PersistentCache<{ lat: number; lng: number } | null>("mapblitz:geocode", 1000);

async function geocodeAddress(address: string): Promise<{ lat: number; lng: number } | null> {
  const cached = geocodeCache.get(address);
  if (cached !== undefined) return cached;

  try {
    const response = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(address)}&limit=1`,
      { headers: { 'User-Agent': 'MatchplayMapViewer/1.0' } }
    );
    if (!response.ok) throw new Error(`Nominatim returned ${response.status}`);
    const data = await response.json();
    const result = data.length > 0
      ? { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) }
      : null;
    geocodeCache.set(address, result, result ? 90 * DAY_MS : DAY_MS);
    return result;
  } catch (e) {
    console.error('Geocode error:', e);
    geocodeCache.set(address, null, 10 * MINUTE_MS);
    return null;
  }
}

// Max tournament duration in days before we consider it a league
const MAX_TOURNAMENT_DAYS = 3;

function isLikelyLeague(t: Tournament): boolean {
  // Exclude tournaments spanning more than MAX_TOURNAMENT_DAYS
  if (t.startUtc && t.endUtc) {
    const start = new Date(t.startUtc).getTime();
    const end = new Date(t.endUtc).getTime();
    const durationDays = (end - start) / (1000 * 60 * 60 * 24);
    if (durationDays > MAX_TOURNAMENT_DAYS) return true;
  }
  
  return false;
}

async function fetchAllPages(): Promise<Tournament[]> {
  const response = await fetch(matchplayUrl("tournaments"));

  if (!response.ok) {
    throw new Error(`Failed to fetch tournaments: ${response.status}`);
  }

  const json = await response.json();
  return json?.data || [];
}

export async function fetchTournaments(): Promise<TournamentWithCoords[]> {
  const tournaments = await fetchAllPages();

  // Filter out leagues and tournaments without locations
  const withLocations = tournaments.filter(t => t.location && !isLikelyLeague(t));

  const results: TournamentWithCoords[] = [];

  for (const t of withLocations) {
    if (t.location!.lat != null && t.location!.lng != null) {
      results.push({ ...t, lat: t.location!.lat, lng: t.location!.lng });
      continue;
    }
    if (t.location!.address) {
      const coords = await geocodeAddress(t.location!.address);
      if (coords) {
        results.push({ ...t, lat: coords.lat, lng: coords.lng });
      }
    }
  }

  return results;
}
