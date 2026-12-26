<?php
// Read-only Matchplay proxy with a shared file cache.
//
//   GET /api/matchplay.php?endpoint=tournaments
//   GET /api/matchplay.php?endpoint=tournaments/123
//   GET /api/matchplay.php?endpoint=tournaments/123/{rounds,games,standings}
//   GET /api/matchplay.php?endpoint=users/456
//
// The API token comes from mapblitz-config.php, which is stored above the web
// root (see server/mapblitz-config.example.php). Kept compatible with PHP 7.4.

declare(strict_types=1);

const LIVE_TTL = 300;        // tournament data: 5 minutes
const PROFILE_TTL = 86400;   // user profiles: 1 day
const RETRY_DELAY = 60;      // wait this long after a failed upstream call
const PRUNE_AGE = 172800;    // delete cache files untouched for 2 days
const LOCK_BUCKETS = 64;

class UpstreamError extends Exception
{
}

function send_json(int $status, string $body): void
{
    http_response_code($status);
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo $body;
}

function send_error(int $status, string $message): void
{
    send_json($status, json_encode(['error' => $message]));
}

/** Looks for mapblitz-config.php in each parent directory, nearest first. */
function load_config(): ?array
{
    $dir = __DIR__;
    while (dirname($dir) !== $dir) {
        $dir = dirname($dir);
        $file = $dir . '/mapblitz-config.php';
        if (@is_file($file)) {
            $config = require $file;
            if (!is_array($config) || empty($config['matchplay_token'])) {
                return null;
            }
            return $config + [
                'cache_dir' => $dir . '/mapblitz-cache',
                'api_base' => 'https://api.matchplay.events/api',
            ];
        }
    }
    return null;
}

/**
 * Maps an endpoint to its upstream path and TTL, or null if it isn't allowed.
 * The query strings are fixed here so callers can't use extra params to get
 * around the cache.
 */
function resolve_endpoint(string $endpoint): ?array
{
    if ($endpoint === 'tournaments') {
        return ['path' => null, 'ttl' => LIVE_TTL];
    }
    if (preg_match('#^tournaments/[1-9]\d{0,9}\z#', $endpoint)) {
        return ['path' => $endpoint . '?includePlayers=1', 'ttl' => LIVE_TTL];
    }
    if (preg_match('#^tournaments/[1-9]\d{0,9}/(rounds|standings)\z#', $endpoint)) {
        return ['path' => $endpoint, 'ttl' => LIVE_TTL];
    }
    if (preg_match('#^tournaments/[1-9]\d{0,9}/games\z#', $endpoint)) {
        return ['path' => $endpoint . '?per_page=100', 'ttl' => LIVE_TTL];
    }
    if (preg_match('#^users/[1-9]\d{0,9}\z#', $endpoint)) {
        return ['path' => $endpoint . '?includeIfpa=1', 'ttl' => PROFILE_TTL];
    }
    return null;
}

/** Returns the raw JSON body. Throws UpstreamError with the HTTP status as its code. */
function matchplay_get(array $config, string $path): string
{
    $ch = curl_init($config['api_base'] . '/' . $path);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_USERAGENT => 'MapBlitz/1.0',
        CURLOPT_HTTPHEADER => [
            'Authorization: Bearer ' . $config['matchplay_token'],
            'Accept: application/json',
        ],
    ]);
    $body = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $error = curl_error($ch);

    if ($body === false) {
        throw new UpstreamError("Matchplay request failed: $error");
    }
    if ($status !== 200) {
        throw new UpstreamError("Matchplay returned HTTP $status", $status);
    }
    json_decode($body);
    if (json_last_error() !== JSON_ERROR_NONE) {
        throw new UpstreamError('Matchplay returned invalid JSON');
    }
    return $body;
}

/** Fetches every page of started tournaments and merges them into one body. */
function fetch_tournaments(array $config): string
{
    $all = [];
    $page = 1;
    do {
        // Decode to objects, not arrays, so empty objects don't turn into [].
        $json = json_decode(matchplay_get($config, "tournaments?status=started&per_page=100&page=$page"));
        if (!isset($json->data) || !is_array($json->data)) {
            throw new UpstreamError('Matchplay returned an unexpected tournament list');
        }
        $all = array_merge($all, $json->data);
        $last_page = (int) ($json->meta->last_page ?? 1);
        $page++;
    } while ($page <= $last_page);

    return json_encode(['data' => $all, 'cached_at' => gmdate('Y-m-d\TH:i:s\Z')]);
}

/**
 * A cache entry has: body (string or null if we never got one), error_status,
 * and expires_at (when to try upstream again).
 */
function read_entry(string $file): ?array
{
    $raw = @file_get_contents($file);
    $entry = $raw === false ? null : json_decode($raw, true);
    return is_array($entry) && isset($entry['expires_at']) ? $entry : null;
}

function write_entry(string $file, array $entry): void
{
    // Write then rename, so readers never see a half-written file.
    $tmp = $file . '.' . getmypid() . '.tmp';
    if (@file_put_contents($tmp, json_encode($entry)) === false || !@rename($tmp, $file)) {
        @unlink($tmp);
        error_log("mapblitz: can't write cache file $file");
    }
}

function is_fresh(?array $entry): bool
{
    return $entry !== null && $entry['expires_at'] > time();
}

function send_entry(array $entry): void
{
    if ($entry['body'] !== null) {
        send_json(200, $entry['body']);
    } elseif ($entry['error_status'] === 404) {
        send_error(404, 'Not found on Matchplay');
    } else {
        send_error(502, 'Matchplay is unavailable');
    }
}

function prune_cache(string $dir): void
{
    foreach (glob($dir . '/*.{json,tmp}', GLOB_BRACE) ?: [] as $file) {
        if ((int) @filemtime($file) < time() - PRUNE_AGE) {
            @unlink($file);
        }
    }
}

function handle_request(): void
{
    if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
        header('Allow: GET');
        send_error(405, 'Only GET is supported');
        return;
    }

    $endpoint = $_GET['endpoint'] ?? '';
    $route = is_string($endpoint) ? resolve_endpoint($endpoint) : null;
    if ($route === null) {
        send_error(400, 'Unknown endpoint');
        return;
    }

    $config = load_config();
    if ($config === null) {
        error_log('mapblitz: mapblitz-config.php is missing or has no matchplay_token');
        send_error(500, 'Server is not configured');
        return;
    }

    $dir = $config['cache_dir'];
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        // Without a cache every visitor would hit Matchplay, so refuse instead.
        error_log("mapblitz: can't create cache directory $dir");
        send_error(500, 'Server cache is not available');
        return;
    }

    $file = $dir . '/' . str_replace('/', '-', $endpoint) . '.json';
    $entry = read_entry($file);
    if (is_fresh($entry)) {
        send_entry($entry);
        return;
    }

    // Only one request refreshes an entry. If we have an old body, everyone
    // else gets that right away. Otherwise they wait for the refresh.
    $lock = @fopen($dir . '/' . (crc32($endpoint) % LOCK_BUCKETS) . '.lock', 'c');
    if ($lock === false) {
        error_log("mapblitz: can't open a lock file in $dir");
        send_error(500, 'Server cache is not available');
        return;
    }
    $has_body = $entry !== null && $entry['body'] !== null;
    if (!flock($lock, $has_body ? LOCK_EX | LOCK_NB : LOCK_EX)) {
        if ($has_body) {
            send_entry($entry);
        } else {
            send_error(500, 'Server cache is not available');
        }
        return;
    }

    // Another request may have refreshed it while we waited.
    $entry = read_entry($file);
    if (!is_fresh($entry)) {
        try {
            $body = $route['path'] === null
                ? fetch_tournaments($config)
                : matchplay_get($config, $route['path']);
            $entry = ['body' => $body, 'error_status' => null, 'expires_at' => time() + $route['ttl']];
        } catch (UpstreamError $e) {
            error_log("mapblitz: $endpoint: " . $e->getMessage());
            // Keep serving the old body if there is one, and back off either way.
            $entry = [
                'body' => $entry['body'] ?? null,
                'error_status' => $e->getCode(),
                'expires_at' => time() + ($e->getCode() === 404 ? LIVE_TTL : RETRY_DELAY),
            ];
        }
        write_entry($file, $entry);
        if ($endpoint === 'tournaments') {
            prune_cache($dir);
        }
    }
    flock($lock, LOCK_UN);
    fclose($lock);

    send_entry($entry);
}

handle_request();
