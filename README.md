<h1 align="center">FluxDM</h1>

<p align="center">
  A multi-segment download manager for Linux: an epoll-driven C engine, a Java daemon that owns
  policy and persistence, and a small binary protocol between them.
</p>

<p align="center">
  <a href="https://github.com/PhillipWanjiru/Fluxdm/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/PhillipWanjiru/Fluxdm/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Platform: Linux" src="https://img.shields.io/badge/platform-linux-lightgrey.svg">
  <img alt="Core: C11" src="https://img.shields.io/badge/core-C11-informational.svg">
  <img alt="Daemon: Java 21" src="https://img.shields.io/badge/daemon-Java%2021-informational.svg">
</p>

FluxDM is a from-scratch download manager for Linux in the tradition of IDM, XDM, aria2 and
JDownloader. The design goal is a fast transfer engine that stays out of the way of everything
else: the hot path (sockets, TLS, byte ranges, disk writes) lives in a small C core that runs
lock-free per download, while queueing, persistence, scheduling and the API live in a JVM daemon
that talks to the core over a versioned binary protocol on a Unix socket.

> **Status: early but real.** The C core and the daemon work end to end and are heavily tested.
> The desktop UI drives the daemon (downloads, live progress, schedule, speed limit) and
> is covered by unit, component and browser checks, though not yet by an end-to-end test against the
> real daemon. The browser extension is a prototype that is not wired in yet.
> See [Project status](#project-status) and [docs/ROADMAP.md](docs/ROADMAP.md) for what is done and
> what is not.

## Highlights

- **Segmented transfers.** Up to 64 parallel HTTP/HTTPS connections per file. Segment boundaries
  are 4 KiB aligned, the output file is pre-allocated with `fallocate(2)`, and writes are coalesced
  into 256 KiB `pwrite()`s. Servers that ignore `Range` are handled as a single stream that reuses
  the probe's connection.
- **One thread per download, one epoll loop per download.** Every segment of a download is driven
  by the same worker thread, so segment code needs no locks. The IPC thread talks to workers only
  through atomics and an `eventfd`.
- **Crash-safe resume.** Per-segment progress is checkpointed every 3 s to `<file>.fluxpart`
  (written to a temporary file and renamed into place). A resume is refused if the remote file
  changed (`ETag` / `Last-Modified` and size are validated). Downloads survive `kill -9`.
- **Polite to servers.** A process-wide per-host gate learns how many connections a server
  tolerates from `HTTP 429` / `503`, honours `Retry-After`, and queues segments instead of
  hammering. It uses additive increase and multiplicative-ish decrease, the same shape TCP uses
  to find a link's capacity. See [docs/RATE_LIMITING.md](docs/RATE_LIMITING.md).
- **Bandwidth control.** Token-bucket limiters, per download and global, adjustable at runtime.
- **Integrity.** Streaming MD5 / SHA-256 verification when a checksum is supplied.
- **TLS 1.2 / 1.3** through OpenSSL with peer certificate and hostname / IP verification.
- **A daemon you can script.** REST API plus STOMP-over-WebSocket push, SQLite persistence, a
  bounded queue with priorities, a scheduler, and automatic recovery: downloads that were running
  when the daemon or the core stopped carry on from their checkpoint.
- **Tested like infrastructure.** C unit suites under AddressSanitizer + UBSan, a behaviour suite
  that drives the real core through scriptable mock servers (retries, resets, redirects, TLS, rate
  limits, crash recovery, IPC abuse), ThreadSanitizer builds, and Java suites that run the daemon
  against both a scripted fake core and the real binary. See [docs/TESTING.md](docs/TESTING.md).

## Architecture

```mermaid
flowchart LR
    subgraph clients ["Clients"]
        UI["Desktop UI<br/>(React + Electron)"]
        EXT["Browser extension<br/>(MV3, prototype)"]
        CLI["curl / scripts"]
    end

    subgraph daemon ["Java daemon (Spring Boot, 127.0.0.1:7171)"]
        API["REST /api/*<br/>STOMP /ws"]
        SVC["DownloadService<br/>QueueService<br/>SchedulerService"]
        DB[("SQLite")]
        BRIDGE["IPCBridgeService<br/>CoreIPCClient"]
    end

    CORE["fluxdm-core (C11)<br/>epoll, HTTP/HTTPS, segments,<br/>resume, host gate, limiter"]
    NET(("Internet"))

    UI --> API
    EXT -.-> API
    CLI --> API
    API --> SVC
    SVC --> DB
    SVC --> BRIDGE
    BRIDGE <-->|"Unix socket, binary frames (v1)"| CORE
    CORE <--> NET
```

The core and the daemon are separate processes. The daemon starts (or adopts) the core, keeps it
connected, restarts it if it dies, and re-synchronises its database with whatever the core is
running. Details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); the wire format is
specified in [docs/IPC_PROTOCOL.md](docs/IPC_PROTOCOL.md).

## Project status

| Component | Directory | Language | Status |
|---|---|---|---|
| Download engine | [`core/`](core) | C11 | **Working.** Extensively tested (unit, integration, behaviour, sanitizers). |
| IPC protocol | [`ipc/`](ipc) | C headers | **Stable**, protocol version 1. |
| Daemon | [`daemon/`](daemon) | Java 21, Spring Boot 3.2 | **Working.** REST, STOMP, SQLite, queue, recovery. Tested with a harness; `mvn package` builds it. |
| Engine layer | [`engine/`](engine) | C++17 | **Frozen prototype, not shipped.** Segment tuning, buffers and BitTorrent building blocks; built and unit-tested standalone, linked into nothing. |
| Browser extension | [`extension/`](extension) | JavaScript (Manifest V3) | **Skeleton.** Offers each browser download to a native-messaging host and cancels the browser's own copy only if the host accepts it; the host cannot pass anything on yet, so the extension changes nothing and loading it is safe. Video capture is [designed](docs/VIDEO_CAPTURE.md), not built. |
| Desktop UI | [`ui/`](ui) | React, Redux, Electron | **Working.** Follows the daemon live; add (now, paused or at a set time), pause, resume, retry, remove; scheduler with time zones; a folder dialog; global speed limit; daemon health; a dark and a light theme. Tested with Jest and in a browser, and run by hand in Electron against the real daemon; not yet run against it in CI. See [Run the desktop UI](#run-the-desktop-ui). |

## Getting started

FluxDM targets Linux (it uses `epoll`, `eventfd` and `fallocate`). The commands below are for
Ubuntu / Debian.

### Prerequisites

```bash
sudo apt install build-essential libssl-dev python3 openjdk-21-jdk maven
```

The C++ engine tests additionally need `g++` (part of `build-essential`).

### Build and run

```bash
git clone https://github.com/PhillipWanjiru/Fluxdm.git
cd Fluxdm
bash dev_start.sh          # builds core/fluxdm-core, builds the daemon, starts it on 127.0.0.1:7171
```

The first run downloads the daemon's Maven dependencies, which can take a few minutes.

By default the daemon looks for the core at `~/Desktop/fluxdm/core/fluxdm-core`. If you cloned
somewhere else, point it at your build:

```bash
java -jar daemon/target/fluxdm-daemon.jar --fluxdm.core.binary-path="$PWD/core/fluxdm-core"
```

### Use it

Every request carries the API token: a random secret that the daemon creates on its first start in
`~/.fluxdm/api-token`, readable only by you.

```bash
AUTH="Authorization: Bearer $(cat ~/.fluxdm/api-token)"

# add a download (8 segments by default; filePath must be absolute or start with ~/)
curl -s -X POST http://127.0.0.1:7171/api/downloads -H "$AUTH" \
     -H 'Content-Type: application/json' \
     -d '{"url":"https://example.org/big-file.iso","filePath":"~/Downloads/big-file.iso","segments":8}'

curl -s -H "$AUTH" http://127.0.0.1:7171/api/downloads                     # list
curl -s -H "$AUTH" -X POST http://127.0.0.1:7171/api/downloads/1/pause
curl -s -H "$AUTH" -X POST http://127.0.0.1:7171/api/downloads/1/resume
curl -s -H "$AUTH" -X PUT  http://127.0.0.1:7171/api/downloads/1/limit \
     -H 'Content-Type: application/json' -d '{"bytesPerSec":500000}'       # 0 = unlimited
curl -s -H "$AUTH" -X DELETE http://127.0.0.1:7171/api/downloads/1         # cancel
curl -s -H "$AUTH" http://127.0.0.1:7171/api/health                        # daemon + core status
```

Without the token a request gets `401`. A request that names another host, or comes from a web page
that is not on the allow-list, gets `403` even with the token ([SECURITY.md](SECURITY.md)).

The UI reads the token itself: the Electron app through its main process, and `npm start` in a browser
when run as `REACT_APP_FLUXDM_TOKEN="$(cat ~/.fluxdm/api-token)" npm start`
([Run the desktop UI](#run-the-desktop-ui)).

| Method and path | Purpose |
|---|---|
| `GET /api/downloads`, `GET /api/downloads/{id}` | List, inspect |
| `POST /api/downloads` | Start a download (`url`, `filePath`, optional `segments`, `priority`, `bandwidthLimit`, `checksumType` + `checksum`); with `?paused=true` it is added to the list and not started |
| `POST /api/downloads/{id}/pause`, `/resume` | Pause, resume |
| `PUT /api/downloads/{id}/limit` | Per-download speed limit in bytes/s |
| `DELETE /api/downloads/{id}` | Cancel and remove partial files |
| `GET /api/bandwidth`, `PUT /api/bandwidth` | Daemon-wide speed limit (`globalLimitBps`) |
| `GET /api/stats`, `GET /api/health` | Totals and live speed; liveness of daemon and core |
| `GET/POST/DELETE /api/scheduler` | Scheduled resumes, one-shot or repeating (`downloadId`, `triggerAt`, `repeatSecs`, and `zone` for a repeat of whole days) |
| `GET/POST /api/categories`, `PUT/DELETE /api/categories/{id}` | Categories: a name, an optional folder and the file extensions that belong to it (`name`, `savePath`, `extensions`); a first start makes six |
| `ws://127.0.0.1:7171/ws` (STOMP) | Live progress on `/topic/downloads` and `/topic/downloads/{id}`; send the token in the `CONNECT` frame's `Authorization` header |

Errors come back as `{"error": "..."}` with a fitting status (400, 404, 409, 503).

### Run the desktop UI

The UI needs Node.js 20 or later and a running daemon (see above). It lists your downloads and follows
them live, adds (now, paused or at a set time), pauses, resumes, retries and removes them, schedules a paused or
failed download in the time zone you choose, and sets the daemon's global speed limit. In the desktop app the folder
fields have a Browse button.

```bash
cd ui
npm ci                   # the exact versions in package-lock.json; also downloads Electron (about 100 MB)
npm run build            # the page the desktop app shows
npm run electron         # the desktop app; it reads the token from ~/.fluxdm/api-token itself
```

To work on it, `npm run electron:dev` starts the React dev server and an Electron window on it, and
`REACT_APP_FLUXDM_TOKEN="$(cat ~/.fluxdm/api-token)" npm start` serves the same page to an ordinary browser at
<http://localhost:3000> (a browser cannot read the token file, so it is handed the token).

If Electron stops at start with `The SUID sandbox helper binary was found, but is not configured correctly`
(Ubuntu 24.04 and later restrict the user namespaces its sandbox would otherwise use), give the helper the owner
and mode it asks for. Do this once after each `npm ci`, and do not start Electron with `--no-sandbox` instead:

```bash
sudo chown root:root ui/node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 ui/node_modules/electron/dist/chrome-sandbox
```

The page runs in a sandbox under a strict Content-Security-Policy and may talk only to the daemon
([SECURITY.md](SECURITY.md)). The UI's tests are `npm test`, `npm run lint` and `npm run test:electron`
([docs/TESTING.md](docs/TESTING.md#the-desktop-ui)).

### Run the core on its own

```bash
make -C core
core/fluxdm-core --help
core/fluxdm-core --limit 0 --log 1 --patience 300
```

| Option | Meaning |
|---|---|
| `--sock <path>` | Unix socket to listen on (mode `0600`). Default: `$XDG_RUNTIME_DIR/fluxdm/core.sock`, else `~/.fluxdm/run/core.sock`; the directory is created private |
| `--limit <bytes/s>` | Global bandwidth cap, `0` = unlimited |
| `--log <0\|1\|2>` | Quiet, info, debug |
| `--patience <s>` | How long a download keeps waiting for a server that answers `429`/`503` while it serves none of our connections (default 300) |
| `--max-downloads <n>` | Most downloads that may be starting or running at once, 1 to 4096 (default 256). A start or resume past it is refused with a message that names the limit; paused, finished and failed downloads do not count |
| `--idle-timeout <s>` | How long a connection is kept for the next request to the same server, 0 to 120 (default 10). `0` turns reuse off: every request then opens its own connection and says `Connection: close`. A server's own `Keep-Alive: timeout`, when shorter, wins |

### Daemon configuration

Defaults live in [`daemon/src/main/resources/application.properties`](daemon/src/main/resources/application.properties).
Any of them can be overridden on the command line (`--key=value`).

| Property | Default | Meaning |
|---|---|---|
| `server.address`, `server.port` | `127.0.0.1`, `7171` | Where the API listens. Keep it on loopback. |
| `spring.datasource.url` | `jdbc:sqlite:${user.home}/.fluxdm/fluxdm.db` | Database file (the daemon creates `~/.fluxdm/` on first start) |
| `fluxdm.core.binary-path` | `${user.home}/Desktop/fluxdm/core/fluxdm-core` | Core binary the daemon spawns |
| `fluxdm.core.socket-path` | *(unset)* | IPC socket. Unset, it is `$XDG_RUNTIME_DIR/fluxdm/core.sock`, or `~/.fluxdm/run/core.sock` when that directory is not private; the directory is created mode `0700`. Set it only to put the socket somewhere else. |
| `fluxdm.api.auth.enabled` | `true` | Require the API token. `false` is for development only: the host and origin checks stay on |
| `fluxdm.api.token-file` | `~/.fluxdm/api-token` | Where the token is kept (created mode `0600` on first start; delete the file to rotate it) |
| `fluxdm.api.allowed-hosts` | `127.0.0.1,localhost,[::1]` | Host names the API answers to; any other `Host` is refused (this stops DNS rebinding) |
| `fluxdm.api.allowed-origins` | `http://localhost:3000,app://-` | Web origins that may call the API (the UI); a request from any other origin is refused |
| `fluxdm.core.global-limit-bps` | `0` | Global speed cap |
| `fluxdm.core.patience-seconds` | `300` | Rate-limit patience passed to the core |
| `fluxdm.max-concurrent-downloads` | `4` | Downloads running at once; the rest wait in the queue |
| `fluxdm.recovery.auto-resume` | `true` | Restart interrupted downloads when the core reconnects |

## Testing

```bash
bash tests/run_all.sh            # C unit + integration + behaviour suites (several minutes; --quick for less)
bash tests/run_daemon_tests.sh   # Java suites against a fake core and the real core (--no-maven to skip the Maven step)
bash tests/smoke_api.sh          # the built daemon's API defences over real HTTP and WebSocket (needs the jar and core built)
bash tests/run_engine_tests.sh   # C++ engine layer
bash tests/run_extension_tests.sh # the browser extension
```

Details, what each suite proves and how to run the sanitizer builds are in
[docs/TESTING.md](docs/TESTING.md).

## Repository layout

```
core/        C11 download engine: epoll loop, segments, HTTP/HTTPS, resume, host gate, limiter, IPC server
ipc/         Wire-protocol headers shared by the core and the daemon (protocol v1)
daemon/      Spring Boot daemon: REST, STOMP, SQLite, queue, scheduler, core supervisor
engine/      C++17 engine layer (segment tuning, buffers, BitTorrent building blocks)
extension/   Browser extension (Manifest V3), prototype
ui/          React + Electron desktop UI
db/          Reference SQL schema, migrations and seed data
config/      Example runtime configuration files
tests/       Unit, integration, behaviour, daemon and engine test suites and their harnesses
docs/        Architecture, protocol, rate limiting, testing, roadmap
.github/     CI and release workflows, issue forms, pull-request template, helper scripts
.githooks/   Local git hooks: commit-message format, no secrets or huge files (see CONTRIBUTING.md)
```

> **History.** `main` starts from the cleaned-up 0.1.0 tree. The working-folder backups that came
> before it are kept, oldest first, as one snapshot commit each on the
> [`archive/desktop-backups`](https://github.com/PhillipWanjiru/Fluxdm/tree/archive/desktop-backups)
> branch. They are not part of `main`'s history.

## Roadmap

Next up, in rough order: a "waiting for server" state in the daemon and UI, per-segment progress, the
browser-extension hand-off, including video capture by watching the requests a page's player makes
([design](docs/VIDEO_CAPTURE.md)), segment jobs for HLS and DASH streams, and a measured comparison with
curl, wget and aria2 that decides what the engine layer should take on. Before 1.0 the whole
project gets an audit. The full list, including known limitations, is in [docs/ROADMAP.md](docs/ROADMAP.md).

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it covers
the commit-message convention (Conventional Commits), the test expectations and the local git hooks.
Security problems: see [SECURITY.md](SECURITY.md). Everyone taking part is expected to follow the
[code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
