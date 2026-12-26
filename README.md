# Matchplay Map Blitz

[![CI](https://github.com/edgiardina/map-blitz/actions/workflows/ci.yml/badge.svg)](https://github.com/edgiardina/map-blitz/actions/workflows/ci.yml)

Map Blitz shows active Matchplay tournaments on a live map.

## Parts

- **Frontend**: a static site. It uses Vite, TypeScript, React, shadcn-ui and Tailwind CSS.
- **API**: one PHP script, `public/api/matchplay.php`. It adds the Matchplay API token and keeps a cache of the responses.

The project does not use a database.

## Cache

The API writes each Matchplay response to a file on the server. All visitors use the same files.

| Data | Location | Cache time |
|---|---|---|
| Tournaments, rounds, games, standings | Server | 5 minutes |
| Player profiles | Server and browser | 1 day in each |
| Map coordinates of addresses | Browser | 90 days |

- Only one request at a time refreshes a cache file.
- If Matchplay does not respond, the API sends the old data. It tries again after 1 minute.
- The API accepts only the endpoints that the frontend uses.

## Set up the server

The server must have PHP 7.4 or later with the `curl` extension.

Do these steps before the first deploy:

1. Get an API token from your Matchplay account.
2. Copy `server/mapblitz-config.example.php` to your home directory on the server. Do not put it in the web root.
3. Change the name of the copy to `mapblitz-config.php`.
4. Add the token to the file.

The API looks for `mapblitz-config.php` in each directory above the script. It makes a `mapblitz-cache` directory next to that file.

cPanel writes the PHP version to `.htaccess` on the server. A deploy can replace that file. If you change the PHP version in cPanel, copy the new `cPanel-generated handler` block to `public/.htaccess`.

## Develop

```
npm install
npm run dev
```

Vite cannot run PHP. The development server sends `/api` requests to `https://mapblitz.edgiardina.com`. Set the `API_PROXY_TARGET` environment variable to use a different server.

## Deploy

A push to `main` builds the site and sends it to the server through FTPS. Refer to `.github/workflows/deploy.yml`.
