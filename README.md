<p align="center"><img src="brand/svg/tagmonia-logo-horizontal.svg" alt="Tagmonia" width="360"></p>

<p align="center"><strong>Tags in harmony.</strong></p>

Tagmonia is a self-hosted web app for tagging a music library. It identifies your albums on MusicBrainz, fills gaps
from Deezer, iTunes, Discogs and other providers, shows every proposed change with where it came from, and writes
Picard-compatible tags only after you have reviewed them, with a backup and undo for every write. Albums that
MusicBrainz does not have yet can be tagged from another source and added to MusicBrainz through its release editor.

> **Status: alpha.** Tagmonia works end to end; the latest version and its changes are on the
> [releases page](https://github.com/cdalamagkas/tagmonia/releases). Expect rough edges, and try it in read-only mode
> or on a copy of your library first. The roadmap is in
> [docs/ARCHITECTURE.md §16](docs/ARCHITECTURE.md#16-implementation-roadmap).

**[Privacy and data handling](PRIVACY.md)** · Tagmonia reads audio locally. Scanning can send metadata searches and,
when configured, audio fingerprints to external services, even in read-only mode. Review the
[provider controls](PRIVACY.md#what-leaves-the-server) before scanning private recordings.

## Contents

- [Features](#features)
- [How it works](#how-it-works)
- [Installation](#installation)
  - [Requirements](#requirements)
  - [Docker Compose](#docker-compose)
  - [First start](#first-start)
  - [Behind a reverse proxy](#behind-a-reverse-proxy)
  - [Updating](#updating)
  - [Backups](#backups)
  - [Other ways to run it](#other-ways-to-run-it)
- [Configuration](#configuration)
  - [Environment variables](#environment-variables)
  - [Settings in the app](#settings-in-the-app)
  - [Providers and credentials](#providers-and-credentials)
- [Sign-in](#sign-in)
- [Jellyfin](#jellyfin)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Dependencies](#dependencies)
- [License](#license)

## Features

**Identification**

- Scans FLAC, OGG Vorbis, Opus, MP3 and M4A files and groups them into releases, multi-disc sets included. A folder of
  untagged files numbered like an album (`01 …`, `02 …`) stays one release; other untagged files are one each.
- Identifies each release on MusicBrainz from existing MusicBrainz IDs, barcode or catalog number, a text search, and
  optional AcoustID fingerprints. Albums with missing tracks are recognised.
- Similar editions are never picked silently: they are shown side by side to choose from. When nothing fits, search
  with your own terms, find it by AcoustID fingerprint, or paste a MusicBrainz link.

**Review**

- Proposes tags the way Picard writes them, including classical credits (composer, conductor, performers, work and
  movement), MusicBrainz genres, and each file's AcoustID ID. Fingerprint any release on demand (Files tab, or many at once from the library) to look its files up on AcoustID, and submit the fingerprints of written releases to AcoustID with their MusicBrainz recording IDs, as Picard does.
- For every field: what the files hold now, what is proposed, and where it comes from. Accept, keep, edit, or lock a
  field so it never changes on this album, this track or any album.
- Fills what MusicBrainz lacks from the same release on Deezer, iTunes and Discogs, and on Tidal and Spotify if you set
  them up: a full release date, a barcode, label and catalog number, ISRCs. Where MusicBrainz and Discogs disagree, you
  choose before anything is written.
- Cover art from the Cover Art Archive, or the largest image another provider has for the same release; embedded,
  saved as `cover.jpg`, or both.

**Writing**

- A backup first, an atomic write, a read-back check with automatic restore, and **undo** for every write. The
  History tab shows what each write changed, field by field, before you undo it.
- Optional renaming and moving of albums by a naming template (built-in or your own), with a preview of every new file
  name; nothing is ever overwritten.
- A read-only mode that never writes to your library.

**Albums MusicBrainz does not have**

- Paste a Deezer, iTunes, Tidal, Spotify, Discogs, Bandcamp or YouTube link on a release. Tagmonia looks for that album
  on MusicBrainz first; if MusicBrainz lacks it, the tags come from the album itself, ready to review and write.
- Add it to MusicBrainz in five guided steps: Tagmonia checks for duplicates, lists artists to add first, and opens
  MusicBrainz's release editor filled in. You submit from your own account; nothing is ever submitted automatically.
  Afterwards the new MusicBrainz IDs are proposed for your files.

**Library**

- Browse by folder, show a specific status or use **Hide** under **All active** to exclude several statuses at once.
  Select releases to identify, fingerprint, submit fingerprints or write ready changes.
- Select **Ignore** to hide releases and skip automatic identification. Find them under **Status → Ignored** to restore them.
- Select two or more releases in the same folder and choose **Merge releases** to identify their files together.
  The grouping survives rescans. Merging discards individual matches and review edits and leaves audio files untouched.
- Go to **Files → Location** to move an album, even after writing tags or when it has no proposal. Choose an
  existing or new library folder, review the paths, then select **Move**. This uses the current tags and naming
  template, keeps the audio and embedded artwork intact, and can be undone from **History**. When metadata
  changes are pending, choose the destination there and move the files with **Write**.
- An inbox for new music: albums copied there are picked up by themselves, prepared, and move into the library when
  you write them.
- Tells Jellyfin to re-read exactly the albums it changed.
- Light and dark themes: follows your system, or choose one in Settings → Account.

## How it works

1. **Scan.** Tagmonia reads your library (and inbox) and groups the files into releases.
2. **Identify.** Each release is matched on MusicBrainz in the background, at MusicBrainz's limit of one request a
   second. Sure matches get their changes prepared; the others ask you to choose.
3. **Review.** Each release's page says where it stands and what to do next. The Changes tab shows each change, the Files tab what the files hold now; **Identify again** at the top right looks the release up again.
4. **Write.** The files are written only when you say so, one release or many at once. Each write can be undone from
   the release's History.

## Installation

Tagmonia runs as a single Docker container, published for amd64 and arm64 as `ghcr.io/cdalamagkas/tagmonia`.

### Requirements

- Docker with the Compose plugin.
- Your music library in a folder on the Docker host (local disk or a mounted network share).
- Optional: free API keys for AcoustID (fingerprints), YouTube, Discogs, Tidal or Spotify, and a Jellyfin API key.
  They can all be added later in the app.

### Docker Compose

**1. Check the permissions of your library.** Tagmonia runs as the user and group you give it in `PUID` and `PGID`
(1000 by default) and nothing else: supplementary groups are dropped. To write tags, that user or that group must be
able to write to the album folders, since each write goes to a temporary file next to the original. Find the numbers
with `id` on the host:

```sh
id yourname     # uid=1000(yourname) gid=1000(yourname) …
ls -ln /path/to/music
```

Tagmonia's own data lives in a Docker volume mounted at `/config`; it sets that up by itself.

**2. Create a folder for Tagmonia with a `docker-compose.yml`:**

```yaml
services:
  tagmonia:
    image: ghcr.io/cdalamagkas/tagmonia:latest
    container_name: tagmonia
    restart: unless-stopped
    ports:
      - "8080:8080"
    env_file: .env
    volumes:
      - /path/to/music:/music
      - tagmonia-config:/config
      #- /path/to/inbox:/inbox
volumes:
  tagmonia-config:
```

**3. Put the settings in a `.env` file next to it:**

```sh
PUID=1000
PGID=1000
# The address you open Tagmonia at; needed behind a reverse proxy or over https.
#TAGMONIA_PUBLIC_URL=https://tagmonia.example.com
# A first try: Tagmonia reads and prepares everything, but never writes.
TAGMONIA_READ_ONLY=true
# A folder for new music (optional, see below).
#TAGMONIA_INBOX_DIR=/inbox
```

[`.env.example`](.env.example) lists every setting, including single sign-on and Jellyfin: copy it to `.env` and edit
it. Keep each comment on its own line. The `.env` file holds secrets, so keep it readable by you alone
(`chmod 600 .env`). [`docker-compose.example.yml`](docker-compose.example.yml) shows Docker secrets as well. For extra
hardening, add `read_only: true` with `tmpfs: [/tmp]`: Tagmonia writes only to `/config`, your library and the inbox.

**4. Start it:**

```sh
docker compose up -d
docker compose logs -f tagmonia
```

### First start

1. Open `http://your-server:8080`. Tagmonia asks you to create the admin account (at least 10 characters for the
   password). To create it from a file instead, set `TAGMONIA_ADMIN_PASSWORD_FILE` (see
   [Environment variables](#environment-variables)).
2. Press **Scan library**. Identification starts by itself and runs in the background; a large library takes a while,
   since MusicBrainz allows one request a second.
3. Optional: add an AcoustID key and any other providers in **Settings → Providers**.
4. Open a few releases and look at their proposed changes. When you are happy with what Tagmonia proposes, take a
   backup of your library, set `TAGMONIA_READ_ONLY=false` in `.env` (or remove the line) and run `docker compose up -d`
   again.

To use an inbox, mount a folder outside your library at `/inbox` and set `TAGMONIA_INBOX_DIR=/inbox`. Albums copied
there appear by themselves; when you write one, it moves into the library under the naming template's name.

For a partial download, go to **Library → Inbox**, check one release and click **Import to release**. Search for the existing
album, select the tracks and choose **Preview import**. Check the paths and skipped tracks before confirming.
The import keeps names and tags, leaves artwork files in the Inbox and can be undone from the Library release’s **History**.

### Behind a reverse proxy

Tagmonia is plain HTTP on port 8080 and needs no special proxy settings. Set `TAGMONIA_PUBLIC_URL` to the address you
open it at: the sign-in cookie then becomes https-only, MusicBrainz knows where to send you back after a submission,
and changes are accepted even if the proxy rewrites the `Host` header.

Caddy:

```caddyfile
tagmonia.example.com {
	reverse_proxy tagmonia:8080
}
```

nginx:

```nginx
server {
    listen 443 ssl;
    server_name tagmonia.example.com;
    # ssl_certificate …

    location / {
        proxy_pass http://tagmonia:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

When the proxy runs in the same Compose project or Docker network, you can drop the `ports:` section so Tagmonia is
reachable only through it.

### Updating

```sh
docker compose pull
docker compose up -d
```

The database is migrated by itself at startup. To stay on a release line, use a version tag instead of `latest`:
`ghcr.io/cdalamagkas/tagmonia:0.1` (patch updates) or `:0.1.0` (exactly that version). Each image comes with an SBOM
and build provenance.

### Backups

Back up the `/config` volume. It holds:

- `tagmonia.db`: releases, proposals, your decisions, and the tag backups that undo needs;
- `settings.json`: the settings made in the app;
- `secret.key`: the key that encrypts the provider credentials saved in the app (unless you set
  `TAGMONIA_SECRET_KEY`). Without it, the saved credentials cannot be read and must be entered again;
- caches (`snaps/`, `covers/`, `thumbs/`) and picture backups (`backups/`).

To copy it while Tagmonia is stopped:

```sh
docker compose stop tagmonia
docker run --rm -v tagmonia_tagmonia-config:/config -v "$PWD":/backup debian:stable-slim \
  tar czf /backup/tagmonia-config.tar.gz -C /config .
docker compose start tagmonia
```

The volume's name is `<project>_tagmonia-config`, where the project is the folder's name; `docker volume ls` shows it.
Tagmonia's undo covers its own writes only, so keep your usual backup of the music library as well.

### Other ways to run it

Plain `docker run`:

```sh
docker run -d --name tagmonia -p 8080:8080 \
  --env-file .env \
  -v /path/to/music:/music -v tagmonia-config:/config \
  ghcr.io/cdalamagkas/tagmonia:latest
```

Build the image yourself:

```sh
git clone --recurse-submodules https://github.com/cdalamagkas/tagmonia.git
cd tagmonia
docker build -t tagmonia .
```

## Configuration

Tagmonia is configured in two places: a few environment variables for how it runs, and **Settings** in the app for
everything else.

### Environment variables

None is required for a basic setup. Settings marked _required for …_ are needed once you turn that feature on;
setting only some of them stops Tagmonia at startup with a message naming the missing ones. Where a setting has a
`_FILE` variant (for Docker secrets), set one of the two. With Docker Compose they go in the `.env` file next to
`docker-compose.yml`; [`.env.example`](.env.example) lists them all.

| Variable                                | Default                       | What it does                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUID` / `PGID`                         | `1000`                        | The user and group Tagmonia runs as, and that own the files it writes. The container starts as root only to give `/config` to them, then runs Tagmonia without any privileges. `0` (root) is refused. Alternatively, set Docker's `user:` and these are ignored                                                                                         |
| `TAGMONIA_PUBLIC_URL`                   | unset                         | Tagmonia's address as your browser reaches it. _Required for single sign-on._ Recommended behind a reverse proxy or over https: the sign-in cookie becomes https-only, changes are accepted even when the proxy rewrites the `Host` header (otherwise they are refused as cross-origin), and MusicBrainz and your identity provider send you back to it |
| `TAGMONIA_READ_ONLY`                    | `false`                       | `true` never writes to the library; recommended for a first try on an existing library                                                                                                                                                                                                                                                                  |
| `TAGMONIA_MUSIC_DIR`                    | `/music`                      | The library inside the container                                                                                                                                                                                                                                                                                                                        |
| `TAGMONIA_CONFIG_DIR`                   | `/config`                     | Database, settings, caches and keys                                                                                                                                                                                                                                                                                                                     |
| `TAGMONIA_INBOX_DIR`                    | unset                         | A folder for new music: its albums are scanned and prepared, and move into the library when written. Must not overlap the library                                                                                                                                                                                                                       |
| `TAGMONIA_PORT`                         | `8080`                        | HTTP port inside the container                                                                                                                                                                                                                                                                                                                          |
| `TAGMONIA_LOG_LEVEL`                    | `info`                        | `debug`, `info`, `warn` or `error`                                                                                                                                                                                                                                                                                                                      |
| `TAGMONIA_ADMIN_PASSWORD_FILE`          | unset                         | The first admin's password, from a file; otherwise you create the admin in the browser on first start                                                                                                                                                                                                                                                   |
| `TAGMONIA_SECRET_KEY`                   | generated                     | Encrypts the provider credentials saved in the app; at least 32 characters. Without it, a random key is generated into `/config/secret.key`                                                                                                                                                                                                             |
| `TAGMONIA_ACOUSTID_KEY` / `_FILE`       | unset                         | AcoustID application key for fingerprint identification (free at acoustid.org/new-application); it can also be saved on the providers page                                                                                                                                                                                                              |
| `TAGMONIA_ACOUSTID_USER_KEY` / `_FILE`  | unset                         | Your own AcoustID user key (acoustid.org/api-key). AcoustID requires it for lookups from 1 January 2027; it can also be saved on the providers page                                                                                                                                                                                                     |
| `TAGMONIA_JELLYFIN_URL`                 | unset                         | Jellyfin's address, so it re-reads the albums Tagmonia wrote. _Required for Jellyfin_ (or set it on the providers page)                                                                                                                                                                                                                                 |
| `TAGMONIA_JELLYFIN_KEY` / `_FILE`       | unset                         | A Jellyfin API key (Dashboard → API Keys). _Required for Jellyfin_                                                                                                                                                                                                                                                                                      |
| `TAGMONIA_JELLYFIN_LIBRARY`             | every library                 | Refresh only this Jellyfin library                                                                                                                                                                                                                                                                                                                      |
| `TAGMONIA_OIDC_ISSUER`                  | unset                         | Your identity provider's issuer URL (https). _Required for single sign-on_                                                                                                                                                                                                                                                                              |
| `TAGMONIA_OIDC_CLIENT_ID`               | unset                         | _Required for single sign-on_                                                                                                                                                                                                                                                                                                                           |
| `TAGMONIA_OIDC_CLIENT_SECRET` / `_FILE` | unset                         | _Required for single sign-on_                                                                                                                                                                                                                                                                                                                           |
| `TAGMONIA_OIDC_GROUP`                   | unset                         | Only members of this group get in. _Required for single sign-on_                                                                                                                                                                                                                                                                                        |
| `TAGMONIA_OIDC_GROUPS_CLAIM`            | `groups`                      | The claim that lists the user's groups                                                                                                                                                                                                                                                                                                                  |
| `TAGMONIA_OIDC_SCOPES`                  | `openid profile email groups` | Scopes asked for                                                                                                                                                                                                                                                                                                                                        |
| `TAGMONIA_OIDC_NAME`                    | the issuer's host name        | The sign-in button reads "Sign in with …"                                                                                                                                                                                                                                                                                                               |
| `TAGMONIA_TRUSTED_HEADER`               | unset                         | The header your reverse proxy puts the user in, e.g. `Remote-User`. _Required for proxy sign-in_                                                                                                                                                                                                                                                        |
| `TAGMONIA_TRUSTED_GROUPS_HEADER`        | `Remote-Groups`               | The header listing the user's groups                                                                                                                                                                                                                                                                                                                    |
| `TAGMONIA_TRUSTED_GROUP`                | unset                         | Only members of this group get in. _Required for proxy sign-in_                                                                                                                                                                                                                                                                                         |
| `TAGMONIA_TRUSTED_PROXIES`              | unset                         | The proxy's addresses or networks, comma separated; the headers count only from these. _Required for proxy sign-in_                                                                                                                                                                                                                                     |

Secrets can come from files, which suits [Docker secrets](https://docs.docker.com/compose/how-tos/use-secrets/). In
`.env`:

```sh
TAGMONIA_ADMIN_PASSWORD_FILE=/run/secrets/admin_password
TAGMONIA_ACOUSTID_KEY_FILE=/run/secrets/acoustid_key
```

and in `docker-compose.yml`:

```yaml
services:
  tagmonia:
    env_file: .env
    secrets: [admin_password, acoustid_key]
secrets:
  admin_password:
    file: ./admin_password.txt
  acoustid_key:
    file: ./acoustid_key.txt
```

### Settings in the app

**Settings** has a section for each area; every section has its own address (`/settings/providers`, …):

| Section         | What you set there                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| Account         | Your password                                                                                          |
| Library & inbox | Folders and files the scan skips (`Podcasts/**`, `**/*.m4b`); how often the inbox is checked           |
| Files & naming  | Whether albums are renamed when written, and the naming template (built-in or your own)                |
| Identification  | When a match is used without asking and when it asks you, AcoustID's minimum score, the signal weights |
| Tags & covers   | Genres from MusicBrainz (how many) or left alone; how cover art is written                             |
| Providers       | Credentials, on/off switches and a health check for each provider                                      |
| MusicBrainz     | Your own MusicBrainz mirror and its rate; musicbrainz.org or test.musicbrainz.org for submissions      |
| Sign-in         | Session lifetimes; single sign-on and proxy sign-in as the environment sets them up                    |
| About           | The version, licence, links to the project and the data sources                                        |

A few settings (the MusicBrainz server, session lifetimes) apply only after a restart; the page says so until then.
Everything is stored in `/config/settings.json`.

### Providers and credentials

**Settings → Providers** lists every provider with whether it works and an on/off switch where it applies; open a row
for its purpose, credentials and a **Test** button. Secrets are stored encrypted (AES-256-GCM) and never shown again
once saved.

| Provider    | Needs                                                                                                                                                                                                                                                            |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MusicBrainz | Nothing                                                                                                                                                                                                                                                          |
| Deezer      | Nothing                                                                                                                                                                                                                                                          |
| iTunes      | Nothing                                                                                                                                                                                                                                                          |
| AcoustID    | Optional, for fingerprint identification: a free application key from <https://acoustid.org/new-application>, and your user API key from <https://acoustid.org/api-key>, which AcoustID requires for lookups from 1 January 2027 and for submitting fingerprints |
| Discogs     | A consumer key and secret from discogs.com → Settings → Developers. Takes effect after a restart                                                                                                                                                                 |
| Tidal       | Optional: a client ID and secret from an app at developer.tidal.com → Dashboard. Takes effect after a restart                                                                                                                                                    |
| Spotify     | Optional: a client ID and secret from an app at developer.spotify.com → Dashboard (accepting Spotify's Developer Terms). Takes effect after a restart                                                                                                            |
| YouTube     | Optional: an API key from Google Cloud: create a project, enable the **YouTube Data API v3**, then Credentials → Create credentials → API key                                                                                                                    |
| Bandcamp    | Nothing, but off until you switch it on: Bandcamp has no official API, so Tagmonia reads its public album pages, and only from a link you give it                                                                                                                |
| Jellyfin    | Optional: the server URL and an API key; see [Jellyfin](#jellyfin)                                                                                                                                                                                               |

AcoustID (both keys) and Jellyfin credentials can also come from environment variables, which win over the app (see
[Environment variables](#environment-variables)).

## Sign-in

### Local account and passwords

The admin account created on first start signs in with a password. Change it in **Settings → Account**. If nobody
can sign in, set a new one from the container; it asks twice without showing what you type, then signs that account
out everywhere:

```sh
docker exec -it tagmonia reset-password admin
# or, in a script:
printf '%s\n' "$NEW_PASSWORD" | docker exec -i tagmonia reset-password admin
```

`TAGMONIA_ADMIN_PASSWORD_FILE` only creates the first admin; changing it later does not reset a password.

### Single sign-on (OpenID Connect)

Tagmonia can sign people in through an OpenID Connect provider (Authentik, Keycloak, Authelia, …). Only members of one
group get in; the password form stays as a fallback.

1. In the provider, create an OAuth2/OpenID client: confidential, authorization code flow, redirect URI
   `<TAGMONIA_PUBLIC_URL>/api/auth/oidc/callback`, with a `groups` claim in its tokens.
2. Create a group (e.g. `tagmonia`) and add the people who may use Tagmonia.
3. Set, next to `TAGMONIA_PUBLIC_URL`:

```sh
TAGMONIA_OIDC_ISSUER=https://auth.example.com/application/o/tagmonia/
TAGMONIA_OIDC_CLIENT_ID=tagmonia
TAGMONIA_OIDC_CLIENT_SECRET_FILE=/run/secrets/oidc_secret   # or TAGMONIA_OIDC_CLIENT_SECRET
TAGMONIA_OIDC_GROUP=tagmonia
TAGMONIA_OIDC_NAME=Authentik                                 # the button reads "Sign in with Authentik"
```

The provider must be reachable over https. Each person gets their own Tagmonia account, matched by the provider's user
ID, never by name, and changes their password at the provider.

### Sign-in by your reverse proxy

If a reverse proxy already signs people in (Authelia, an Authentik outpost, oauth2-proxy), Tagmonia can take the user
from its headers. They are believed only from the proxy's own address, and only members of one group get in; the
password form stays as a fallback.

```sh
TAGMONIA_TRUSTED_HEADER=Remote-User
TAGMONIA_TRUSTED_GROUPS_HEADER=Remote-Groups   # the default
TAGMONIA_TRUSTED_GROUP=tagmonia
TAGMONIA_TRUSTED_PROXIES=172.18.0.0/16         # the proxy's address or its Docker network
```

Make sure Tagmonia is reachable only through the proxy, and that the proxy sets these headers itself rather than
passing on what the browser sent. Signing out happens at the proxy.

## Jellyfin

After each write or undo, Tagmonia asks Jellyfin to re-read exactly the albums it changed, so Jellyfin shows the new
tags (and drops removed ones) without a full library scan.

1. In Jellyfin, create an API key: Dashboard → API Keys.
2. In Tagmonia, open **Settings → Providers → Jellyfin** and enter the server URL (as Tagmonia's container reaches it,
   e.g. `http://jellyfin:8096`), the key and, optionally, the name of the music library. Or set
   `TAGMONIA_JELLYFIN_URL`, `TAGMONIA_JELLYFIN_KEY` and `TAGMONIA_JELLYFIN_LIBRARY`.
3. Press **Test**.

Jellyfin may mount the music at a different path: albums are found by their folders inside the library.

## Troubleshooting

- **A write fails with "permission denied".** The `PUID`/`PGID` user cannot write to that album folder. Check with
  `ls -ln` and fix the owner or mode on the host, or change `PUID`/`PGID`. Remove `:ro` from the music volume if you
  added it.
- **Saving anything says "cross-origin request refused".** Your reverse proxy changes the `Host` header. Set
  `TAGMONIA_PUBLIC_URL` to the address you open Tagmonia at.
- **Tagmonia stops at startup with an error about a variable.** Read the message in `docker compose logs tagmonia`: it
  names the variable that is wrong or missing (values are never printed, as they may be secrets).
- **Saved credentials are reported as unreadable.** The encryption key changed (a new `/config` volume or a different
  `TAGMONIA_SECRET_KEY`). Enter the credentials again, or restore `secret.key` from a backup.
- **Identification is slow.** MusicBrainz allows one request a second, so a first pass over a large library takes
  hours. Writes you start go first and do not wait for it. A [MusicBrainz mirror](https://musicbrainz.org/doc/MusicBrainz_Server/Setup)
  (Settings → MusicBrainz) lifts the limit.
- **Health.** `GET /api/health` answers without signing in; the image's Docker health check uses it.

## Development

All tooling runs in a Docker container; nothing needs to be installed on the host except Docker and git.
`scripts/dk` builds the dev image (`docker/dev.Dockerfile`: Deno, ffmpeg, mutagen, Pillow, fpcalc) on first use and
runs a command in it with the repo mounted.

```sh
git clone --recurse-submodules https://github.com/cdalamagkas/tagmonia.git   # or: git submodule update --init
scripts/dk scripts/gen_fixtures.sh       # generate test audio (tests/fixtures/audio, gitignored)
scripts/dk deno task test                # all tests
scripts/dk deno task lint
scripts/dk deno task fmt
scripts/dk deno task check               # type-check
DK_PORTS=8080:8080 scripts/dk deno task dev:server   # API on :8080
DK_PORTS=5173:5173 scripts/dk deno task dev:web      # Vite dev server on :5173 (proxies /api)
DK_REBUILD=1 scripts/dk true             # rebuild the dev image
# synthetic 300-album library in dev/music (what dev:server scans); never point it at a real library
scripts/dk deno run --allow-read --allow-write --allow-env --allow-run=python3 scripts/gen_library.ts --albums 300
```

`deno task dev` starts both servers in one container (publish both ports with two `-p` flags if you run it that way).

- Design and decisions: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (the source of truth)
- Contributor and agent conventions: [AGENTS.md](AGENTS.md)

### A throwaway Jellyfin for development

To see writes the way a music server does, run a dev Jellyfin over a **test** music folder (never your real library;
Tagmonia writes to it):

```sh
TAGMONIA_TEST_MUSIC=/path/to/test-music UID=$(id -u) GID=$(id -g) \
  docker compose -f docker/jellyfin-dev.compose.yml up -d     # http://localhost:8096
DK_NETWORK=tagmonia-dev scripts/dk deno run -A scripts/dev_jellyfin.ts
# first-run setup, a "MusicTest" library over the folder, and an API key in dev/secrets/ (gitignored, never printed)
```

Then run Tagmonia on the same folder with `DK_NETWORK=tagmonia-dev DK_MUSIC=/path/to/test-music` and
`TAGMONIA_MUSIC_DIR=/music TAGMONIA_JELLYFIN_URL=http://tagmonia-dev-jellyfin:8096
TAGMONIA_JELLYFIN_KEY_FILE=dev/secrets/jellyfin_key TAGMONIA_JELLYFIN_LIBRARY=MusicTest`. `scripts/dk` passes every
`TAGMONIA_*` variable of your shell into the container by name.

### TagIO

Tag reading and writing go only through `server/tagio/`. The production implementation is a Python
[mutagen](https://mutagen.readthedocs.io/) sidecar (decision D7). The conformance suite in `tests/tagio/` checks every
canonical field on FLAC, OGG Vorbis, Opus, MP3 and M4A against Picard's tag mapping, inspecting raw bytes with an
independent inspector. To re-run it against the taglib-wasm spike:

```sh
scripts/dk sh -c 'TAGMONIA_TAGIO_IMPL=taglib-wasm deno task test:tagio'
```

### Releases

See the [release guide](docs/RELEASING.md) for the release notes template, history collection and publication steps.

A version tag (`v1.2.3`) builds the image for amd64 and arm64, checks it, and publishes it to GHCR as `:1.2.3`, `:1.2`,
`:1` and `:latest`, with an SBOM and build provenance.

## Dependencies

Every dependency is pinned (`deno.json`, `deno.lock`, the Harmony submodule commit, the Deno base image tag).

| Dependency                              | Why                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Harmony (submodule)                     | Provider lookups, release merging and MusicBrainz seeding (§4.1)                                  |
| `hono`                                  | HTTP framework (§4)                                                                               |
| `zod`                                   | Schema validation of all external input: env, HTTP bodies, sidecar output (AGENTS.md conventions) |
| `hash-wasm`                             | Argon2id password hashing, pure WebAssembly (D20)                                                 |
| `oauth4webapi`                          | OpenID Connect sign-in: discovery, PKCE, state and nonce checks, ID-token validation (D69)        |
| `@std/path`                             | Glob matching for the scanner's ignore patterns                                                   |
| `node:sqlite` (built into Deno)         | Database (D19); not a separate dependency                                                         |
| `preact`, `vite`, `@preact/preset-vite` | Web UI and its build (§4)                                                                         |
| `@std/assert`                           | Test assertions                                                                                   |
| `taglib-wasm`                           | TagIO spike implementation kept so the D7 decision can be re-checked; not used in production      |
| mutagen, Python 3 (Debian packages)     | Production TagIO sidecar (D7)                                                                     |
| Chromaprint `fpcalc` (Debian package)   | Fingerprinting for AcoustID identification (§8)                                                   |
| Pillow (Debian package)                 | Cover thumbnails for the library and release pages (D50)                                          |

Third-party licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

Tagmonia is licensed under the [GNU General Public License v3.0](LICENSE).
