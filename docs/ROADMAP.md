# Roadmap

Where FluxDM is, what comes next, and what it cannot do yet. This is a plan, not a promise: order
follows dependencies and what hurts most, and it changes when something is learned.

- [Where things stand](#where-things-stand)
- [Next](#next)
- [Later](#later)
- [Before 1.0: the audit](#before-10-the-audit)
- [Known limitations](#known-limitations)

## Where things stand

**Released as 0.1.0**

- [x] C core: epoll-driven multi-segment HTTP / HTTPS engine, crash-safe resume, MD5 / SHA-256
      verification, token-bucket limiter, TLS with certificate and hostname / IP verification
- [x] Versioned binary IPC protocol with back-pressure ([IPC_PROTOCOL.md](IPC_PROTOCOL.md))
- [x] Per-host connection gate, `Retry-After`, silence-based patience ([RATE_LIMITING.md](RATE_LIMITING.md))
- [x] Java daemon: REST, STOMP push, SQLite persistence, bounded priority queue, scheduler, core
      supervision and recovery after a crash or restart of either process
- [x] Unit, integration, behaviour and daemon test suites; ASan, UBSan and TSan builds
      ([TESTING.md](TESTING.md))

**Unreleased** ([CHANGELOG.md](../CHANGELOG.md))

- [x] Local API hardening: `Host` and `Origin` allow-lists, a bearer token on REST and STOMP, and a
      private directory for the IPC socket and for `~/.fluxdm` ([SECURITY.md](../SECURITY.md))
- [x] Desktop UI connected to the daemon: the downloads list follows it live, with add, pause, resume,
      retry and remove, real speeds, a Scheduler, the global speed limit and the daemon's health; the
      Electron shell serves the page as `app://-/` under a Content-Security-Policy
      ([ARCHITECTURE.md](ARCHITECTURE.md#4-the-desktop-ui))
- [x] Core: connections are kept for the next request (`--idle-timeout`), absolute redirect targets are cleaned and
      a `Content-Range` that cannot be true is refused, the binary is built hardened and checked in CI, the core
      sets `no_new_privs` and refuses the system calls it never makes, a limit on running downloads
      (`--max-downloads`), and a file that cannot fit is refused before the disk is asked
      ([SECURITY.md](../SECURITY.md))
- [x] Desktop shell and UI: no developer tools in the packaged app, an alert in place of an empty window when a
      view breaks, rows marked stale when the daemon is lost, one dialog that traps the focus, text and controls
      at WCAG AA with a visible keyboard focus, and a light theme with "Match system", painted from the first
      frame ([ARCHITECTURE.md](ARCHITECTURE.md#45-looks-focus-and-a-broken-view))

**Prototypes, not wired in yet:** the Manifest V3 extension and the C++ engine layer.

## Next

In rough order. Each item says what it depends on, so the order is not arbitrary.

1. **A "waiting for server" state.** A download queued behind a host's connection limit currently
   reports as running with no progress. The core knows exactly why it is waiting; it should say so.
   Needs one additional status value in the protocol (an additive change that older readers can
   ignore), a daemon status and a UI badge.
2. **Per-segment progress.** The protocol reports aggregate progress only, so the UI draws the overall
   progress in segment-sized steps, not each segment's own. Add a per-segment breakdown to `STATUS` (a
   protocol change, so a version bump or an optional trailing section) and persist nothing: the core
   already tracks it.
3. **Request headers in `START`.** Cookies, `Referer` and `User-Agent` are what make a browser
   hand-off work for downloads behind a login. Today the protocol has no place for them. Needs a
   protocol extension and daemon support first, then:
4. **Browser-extension hand-off, and video capture.** Today the extension offers each download to the
   native-messaging host and cancels the browser's own copy only if the host answers `accepted`; the host cannot
   pass a download on yet and says so, so the browser keeps every download and the extension does nothing. Pass
   URL and headers to the daemon through the host (with the API token, which the host can read from `~/.fluxdm/api-token`),
   and show progress in the popup. The same hand-off carries **the media a page plays**, which is how FluxDM
   will download videos: not with an extractor such as yt-dlp, which has to follow every site's player, but
   the way IDM's FAQ describes its own extension, which "examines all sent and received data from websites to
   detect download links". The extension watches the requests the page's player makes (`webRequest`),
   recognises the media, and hands the address and the headers to the daemon. The design is
   [VIDEO_CAPTURE.md](VIDEO_CAPTURE.md), as mathematics with an executable check of its formulas; its
   [build order](VIDEO_CAPTURE.md#13-build-order) takes single and chunked files here, HLS next (item 5),
   then DASH, address refresh and capture by playback. Two assumptions are confirmed on a real browser before
   the extension is built on them: that a Manifest V3 `webRequest` listener sees `Cookie` and `Referer`, and
   that it does not see `Authorization` (Chrome's reference lists it among the headers it does not provide).
5. **Segment jobs.** An HLS or DASH stream is not one file but hundreds of small requests in a fixed order,
   some of them encrypted, and the core's download of one file cannot express that. Add a job that is a list
   of requests (address, optional byte range, optional AES-128 key and IV), fetched on several connections,
   written in order inside a bounded window, retried and checked per segment, and resumed at segment
   granularity; the daemon reads the manifest and plans the job (variant, size ceiling, free space). Needs a
   protocol extension and items 3 and 4. The number of connections and the size of the window come from the
   model in [VIDEO_CAPTURE.md](VIDEO_CAPTURE.md#7-fetching-how-fast-and-in-what-order), whose parameters the
   measurements of item 7 supply.
6. **Validate on every segment.** Send `If-Range` with the probe's validator and compare `ETag` /
   `Last-Modified` on each response, so a file that changes in place *without changing size* during a
   single run is detected. Today only a size change is caught outside a resume.
7. **Measure FluxDM against curl, wget and aria2, and use them where they win.** The question is not which
   tool is best but when each one finishes a given download first, and the answer has to come from a model
   and measurements. The model: a download of `S` bytes takes `T = T_setup + S / R(n) + T_tail`, where
   `T_setup` is everything before the first payload byte (DNS, TCP, TLS, the probe, the extra connections),
   `R(n) = min(B, n·r_c, r_server)` is the rate with `n` connections (`B` the link, `r_c` one connection's
   rate, `r_server` any cap the server applies) and `T_tail` is the wait for the slowest segment. Comparing
   `n` connections with one gives a break-even size `S* ≈ ΔT_setup · r_c · n / (n − 1)`, where `ΔT_setup` is
   the extra start-up cost of the `n` connections: below `S*` a single connection finishes first, above it the
   segments do. So a tool with a cheaper start should win small files and a tool with a better `R(n)` large
   ones. Where a tool beats FluxDM by more than the noise, FluxDM changes: either the gap is closed in its own
   engine (the "Later" items below are the candidates) or the transfer is handed to that tool in the cases
   where it wins. The plan:
   - A benchmark in `bench/` that builds a network namespace with `tc netem` (bandwidth, latency, loss, a
     per-connection cap, a server that limits connections) and serves files of different sizes from it, so the
     conditions are reproducible and not the internet's mood.
   - At least 20 interleaved runs per tool and condition (A, B, C, A, B, C, … so that drift touches every tool
     alike), medians with bootstrap confidence intervals, and a Mann–Whitney test with Cliff's δ as the effect
     size: a difference counts when its interval excludes zero *and* the effect is not small.
   - Delegation, if the numbers call for it: aria2 through its JSON-RPC interface as an optional backend the
     daemon can pick per download, and curl through `libcurl` where its connection reuse, HTTP/2 or proxy
     support beat the core's. The daemon chooses from the model and the measured `S*`, not from a hard-coded
     rule.

## Later

- **Dynamic segment rebalancing.** When a segment finishes early, split the largest remaining range
  instead of leaving a connection idle. The engine layer's `SegmentManager` and `AdaptiveTuner` were written for
  this; they are integrated only if the benchmark shows a gap that they close, and otherwise the core gets the
  rule itself.
- **TLS session resumption.** Idle connections are kept for the next request (`--idle-timeout`), but a new
  connection to a server that was talked to a minute ago still pays a full handshake, and a download with 8 or 64
  segments pays it once per segment. Caching the session per server (`SSL_get1_session`, `SSL_set_session`)
  shortens those; it is worth doing only if the benchmark shows the handshakes in the total.
- **Proxy support.** `http_proxy` / `https_proxy` environment variables and `CONNECT`.
- **Packaging.** A `systemd --user` unit, a `.deb`, and release artifacts built by CI.
- **Persistent host knowledge.** Remember what each host tolerates across restarts, so the first
  download after a restart does not have to rediscover a connection limit.
- **BitTorrent.** Out of scope for 1.0 (decided). The engine layer has the building blocks (bencode, metadata,
  magnet links, peer discovery, SHA-1) and is frozen: it is not built into the core, the daemon or any package.
  A working client is a separate, large piece of work. FTP and QUIC are not planned.

## Before 1.0: the audit

The first pass, phase by phase, is done: [AUDIT.md](AUDIT.md) says where each phase stands and what is left in it,
lists what was found and fixed, plans the harden, refactor and optimise pass that follows the last phase, and keeps
a register of every open item with an ID, a class and a size. The candidates below are in that register or in the
pass it plans. What follows is the standing description of the pass.

Before a 1.0 release the whole project gets one pass, from the first phase (the C core) outward through the
engine layer, the daemon, the extension and the UI. The goal is industry-grade code that
installs and runs reliably on a machine that is not the author's:

- **Refactor and optimise** what the phases left rough; **remove the stubs** and everything nothing uses.
- **Make it installable elsewhere.** No path tailored to one desktop (the daemon's default core path is
  `~/Desktop/fluxdm/core/fluxdm-core`), a `systemd --user` unit
  and a `.deb`, a documented install and upgrade, and a clean-machine test in CI.
- **Hold every part to the same standard**: lint, tests and sanitizers where they apply, documented behaviour,
  no warnings.

Candidates found so far: a list to start from, not the audit.

*UI and shell*

- Categories (decided: implement). *Done, on `feat/categories`:* the daemon keeps a name, a default folder and a list
  of extensions for each (`/api/categories`; a first start makes six), a download is filed by the extension of its
  file name, and the UI has a sidebar list with counts that narrows the downloads, a Categories tab in Settings, and
  a new-download dialog that offers the folder of the category its file name puts the download in. A category's
  folder is typed, or chosen with the Browse button of the desktop app (below).
- Unused code. *Done, on `feat/shell-ui`:* `electron/tray.js`, three API wrappers that only the tests called
  (`getOne` and `setLimit` in `api/downloads.js`, `getStats` in `api/stats.js`), three shared components (`Button`,
  `Tooltip`, `ProgressBar`) and a stylesheet that nothing imported are removed. `CategoryList.jsx` stayed until the
  categories were built, and is their sidebar list now.
- One shared modal with a focus trap and focus return. *Done, on `feat/shell-ui`:* both dialogs are built on one
  (`Shared/Modal`) that is drawn at the end of `<body>`, shuts the page behind it, wraps the focus and gives it back.
- Electron 29 is no longer supported upstream, and the packaged app carries it (it is a development dependency, so
  `npm audit --omit=dev` does not show it; plain `npm audit` lists 45 advisories against 29.4.6): move to a
  supported major, then re-run the shell's tests and a real-Electron smoke test. `react-scripts` is unmaintained
  and carries 35 of the 37 packages `npm audit` flags (15 high among the 37); they are build and test tools that
  the packaged app does not contain: move to Vite. recharts 2 is deprecated: move to 3.
- Install scripts: of the 1,423 packages in the lockfile, four declare them: `electron` (it downloads its
  binary), `core-js` and `core-js-pure` (they print a funding notice) and `fsevents` (macOS only). Only
  Electron's is needed. When the npm in use can restrict install scripts to an allow-list, adopt it, so that a
  future dependency's script does not run unasked.
- Dim text (`--text-dim: #666` on `#0a0a0a`) was about 3.5 : 1, under the 4.5 : 1 that WCAG AA asks of small text.
  *Done, on `feat/shell-ui`:* it is 5.3 : 1 or more in both looks, the edges of fields, the focus ring and the
  progress bars reach 3 : 1, and a test checks every pair that is drawn.
- When the daemon is lost the list kept showing the last state it reported (running, with speeds) and only the
  banner said the connection was gone. *Done, on `feat/shell-ui`:* the rows are marked stale.
- Scheduling needs a paused or failed download; offer "add and start later" as one step. Repeating schedules use
  a fixed number of seconds, so across a daylight-saving change they drift by an hour. *Done, on
  `feat/schedule-folders`:* the new-download dialog adds a download now, paused, or paused with a schedule
  (`POST /api/downloads?paused=true`); a repeat of whole days keeps its clock time in the time zone chosen for it (the
  daemon reads the zone with `java.time`, and the form offers the browser's list); any other repeat is still a count of
  seconds.
- A folder picker for the destination (a narrow IPC next to `apiToken`, like it) instead of a typed path. *Done, on
  `feat/schedule-folders`:* `window.fluxdm.pickFolder(start)`, answered only to the app's own page, shows the system's
  folder dialog, and the folder fields have a Browse button in the desktop app. In a browser there is no such
  button and the folder is typed.
- An end-to-end job: start the daemon the `daemon` job already builds and drive the built page in a browser, in
  place of the stand-ins the UI is tested against today.
- The packaged app needs `chrome-sandbox` set up by hand on Ubuntu 24.04 and later ([README](../README.md#run-the-desktop-ui));
  a `.deb` should do it.
- The packaged window kept Electron's default menu, which includes Reload and Toggle Developer Tools. Decided:
  no developer tools at all in the packaged app. *Done, on `feat/shell-ui`:* the packaged app has a menu of its own,
  the window has them switched off, and the UI is debugged in an ordinary browser against the development server.

*Daemon*

- The STOMP broker sends no heartbeats, so a half-open connection is noticed only by the client's own timeout.
- SockJS's credentialed `GET /ws/info` is answered from `app://-`: the built UI, run by hand in Electron against
  the real daemon, connects and stays connected. What the daemon answers from `http://localhost:3000`, the
  development server, is still unchecked; the UI's tests and the browser check use stand-ins.

*Order of work*

Each step is a branch stacked on the one before it, with its own pull request, so that every step can be read,
tested and merged on its own.

1. The core's protocol handling: redirect targets, `Content-Range`, the hardened build checked on the binary, and
   connection reuse. *Done, on `feat/core-protocol`.*
2. The shell and the UI, in three pull requests. The first is done, on `feat/shell-ui`: no developer tools, an
   error boundary, stale rows, accessibility, and the Appearance tab with a light theme. The second is done, on
   `feat/categories`: the categories, in the daemon and in the sidebar, Settings and the new-download dialog. The
   third is done, on `feat/schedule-folders`: a folder picker, and schedules that keep their clock time across a
   daylight-saving change, with the paused add they needed.
3. The daemon: production defaults, Flyway, heartbeats, limits, a check that the IPC constants match the core's.
4. The extension: every browser, the real hand-off with the API token, the rules of VIDEO_CAPTURE section 11.
5. Install: build scripts, an installer that keeps the database on upgrade, a `systemd --user` unit, a `.deb`, a
   clean-machine job in CI.
6. The toolchain: a supported Electron, Vite, recharts 3, an advisories gate, an SBOM, pinned actions.
7. CI gates, and the fuzz harnesses in the repository.
8. Refactoring to the complexity budget.
9. Capture in the browser, in the build order of VIDEO_CAPTURE.
10. The benchmark against curl, wget and aria2, and optimisation only where its intervals call for it.

## Known limitations

Stated plainly, so nobody has to find them the hard way.

| Area | Limitation |
|---|---|
| Platform | Linux only. The core uses `epoll`, `eventfd` and `fallocate`. |
| Protocols | HTTP/1.1 and HTTPS only: no FTP, SFTP, HTTP/2 or HTTP/3. |
| Network | No proxy support; the core connects directly. Idle connections are kept for the next request (10 s by default, `--idle-timeout`); a new TLS connection still pays a full handshake (no session resumption). |
| Requests | No cookies, custom headers or `Referer`; Basic authentication from URL userinfo only. |
| Integrity | A file that changes in place without changing size during a single uninterrupted run is not detected (see "Validate on every segment"). A resume does validate. |
| `Retry-After` | Only the delta-seconds form is understood (the HTTP-date form is ignored), capped at one hour. |
| Rate limiting | Host knowledge is per process and in memory, per `host:port`; the table holds 64 hosts. |
| Progress | Aggregate only; no per-segment breakdown over IPC, so the UI's segment bars show the overall progress in steps. |
| API | One token for all clients, readable by every program that runs as you; keep the API on `127.0.0.1` ([SECURITY.md](../SECURITY.md#known-limitations)). |
| Engine layer | A frozen prototype: not linked into the core and not shipped. BitTorrent is not part of 1.0. |
| UI | The Browse button for a folder is in the desktop app only (in a browser the folder is typed); the packaged app runs on Electron 29, which is out of support. |
| Extension | A prototype. |
| Video | None yet. Capture from the browser is designed ([VIDEO_CAPTURE.md](VIDEO_CAPTURE.md)) and not built; streams protected by DRM will not be captured. |
