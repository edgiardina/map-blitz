// public/api/matchplay.php adds the API token and caches responses on the
// server, so all visitors share one copy.
export function matchplayUrl(endpoint: string): string {
  return `/api/matchplay.php?endpoint=${encodeURIComponent(endpoint)}`;
}

/** Returns the parsed JSON, or null if the request got an error status. */
export async function fetchMatchplay(endpoint: string) {
  const res = await fetch(matchplayUrl(endpoint));
  if (!res.ok) return null;
  return res.json();
}
