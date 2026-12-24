# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0, a minor version may
contain incompatible changes; they are listed under **Changed** or **Removed** and marked
**BREAKING**.

## [Unreleased]

### Added

- **A design for capturing video in the browser** ([docs/VIDEO_CAPTURE.md](docs/VIDEO_CAPTURE.md)): how an
  extension recognises the media a page plays, how requests are grouped into streams, how HLS and DASH
  manifests are read, and how many connections to open and in what order, each as a formula with a worked
  example. Nothing in the product does this yet. `tests/capture_model_check.py` runs 20 checks of the formulas
  against brute force, exhaustive search and simulation; `tests/mutation_capture.py` breaks 23 of them to show
  that the checks notice; CI runs both.
- Settings `fluxdm.api.allowed-hosts`, `fluxdm.api.allowed-origins`, `fluxdm.api.auth.enabled` (a
  development switch that turns off the token check only; `Host` and `Origin` stay enforced) and
  `fluxdm.api.token-file`.
- The UI prototype sends the token: the Electron app reads it from `~/.fluxdm/api-token`, and `npm start`
  in a browser takes it from `REACT_APP_FLUXDM_TOKEN`.
- `tests/smoke_api.sh`, which starts the built daemon and checks the defences below over real HTTP and
  WebSocket (CI runs it after the Maven build), and the `ApiSecurityTest` suite for the logic behind them.
- **The desktop UI is connected to the daemon.** The downloads list follows the daemon live (STOMP over SockJS:
  a snapshot, then events, taken again after any gap) instead of polling, and shows the daemon's own progress,
  speed and time left. A download can be added (with a destination), paused, resumed, retried and removed, and the
  daemon's refusals appear in plain words. There are views for the Scheduler (resume a paused or failed download
  at a time, once or repeating) and Settings (the daemon's global speed limit). The sidebar shows the real total
  speed and the daemon's health, and a banner says when the daemon or its core is gone.
- `npm run lint` (ESLint, no warnings allowed; CI runs it) and `npm run test:electron` (the Electron shell's rules
  against a stand-in for Electron). 930 Jest tests and 72 shell tests; the CI `ui` job runs both, with the
  production build. `tests/mutation_electron.py` breaks the shell's rules one at a time and checks that a test
  notices (105 changes; not part of CI).
- **An audit of every phase** ([docs/AUDIT.md](docs/AUDIT.md)): for each phase, what the plan asked for, what
  exists, how it was checked, what was fixed and what is left; the plan for the hardening, refactoring and
  optimisation pass that follows the last phase; seven decisions for the maintainer; and a register of 48 open
  items, each with a class and a size. The defects the audit fixed are listed under **Fixed**.
- `fluxdm-core --max-downloads <n>`, 1 to 4096 (default 256): the most downloads that may be starting or running
  at once. See **Security**.
- **Connection reuse.** A connection whose response has been read to its very end is kept for the next request to
  the same server (host name, port and scheme), by default for 10 seconds; `fluxdm-core --idle-timeout <seconds>`,
  0 to 120, changes that, and `0` turns reuse off. The probe's connection now carries the first segment, a
  redirect to the same server goes over the connection that is already open, and a second download from the same
  site, or a segment's retry, starts without a new TCP connection and TLS handshake. The server's own
  `Keep-Alive: timeout` and `max` are honoured, a connection is looked at before it is used (servers close idle
  connections whenever they like), and one that turns out to be dead costs a repeat of the request on a new
  connection, not a retry. At most 8 idle connections are kept per server and 64 in all, they hold no slot of the
  host gate, and the ones kept for a server that answers `429` or `503` are closed. A connection is kept only when
  the body was read to the end of its framing, so a response that says both `Transfer-Encoding: chunked` and
  `Content-Length` (RFC 9112 section 6.3), a `206` whose `Content-Length` is not the span of its `Content-Range`, and
  one with bytes after its end are never kept. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#24-http-and-tls). The
  behaviour suite has a test for it of 96 checks (`tests/shim_peek.c` makes the race with a server's close happen on
  demand), its HTTPS test (seven new checks) goes over a TLS server that keeps connections and one that closes them,
  and the whole suite can be run with every test server keeping connections alive (`FLUXTEST_KEEPALIVE=1`); the C
  unit suites gain 208 checks, for the pool (over real sockets and from several threads), the `Keep-Alive` header and
  what a connection learns from a response head.
- **A light theme.** Settings, Appearance offers Dark, Light and Match system (the look the computer is set to,
  followed while the app is open). The choice is kept with the other settings, and a kept value that is no choice
  starts dark. Every colour of the interface is a name in `styles/tokens.css` with a value for each look, and
  `public/theme-init.js` puts the saved look on the page before its first frame, so a window left on Light does not
  start dark. The tests read the stylesheet and every source file: they fail for a colour typed anywhere else, a name
  that one look lacks, and any pair that is drawn (text on its surface, a tone on its tint, the edge of a field,
  the focus ring) under WCAG 2.1 AA in either look.
- **An alert in place of an empty window when a view breaks.** Each view has an error boundary, and one surrounds the
  app. A component that throws while rendering is replaced by an alert that names the view and shows the message,
  with Try again and Reload window; the sidebar and the other views stay usable.
- **Rows go stale when the daemon is lost.** While the live feed is down, or the daemon says its core is, running and
  queued downloads say "no live data" in place of a speed, are drawn dashed and muted, and show no time left; the
  speed in the sidebar and in the graph reads zero. They used to keep the last speeds as if they were live. Paused,
  failed and finished rows are not marked.
- **One dialog under both dialogs** (`Shared/Modal`): it is drawn at the end of `<body>`, the page behind it is made
  inert and hidden from screen readers, Tab wraps inside it, the focus returns to what had it, and Escape is answered
  in one place. The new-download dialog's close button now waits for the daemon's answer, as Cancel and Escape did.
- **A visible keyboard focus.** `:focus-visible` draws a ring; fields have an edge that reaches 3 : 1; dim text is
  5.3 : 1 or more (it was about 3.5 : 1); animations and transitions end for whoever has asked the system for
  reduced motion.
- **Categories.** A category is a name, an optional default folder and the file extensions that belong to it; a first
  start makes six (Video, Audio, Documents, Compressed, Software, General). A download is not stored with one: its
  file name decides, by the longest extension that fits, so changing the categories also files the downloads there
  already are. The daemon keeps the list (`GET` and `POST /api/categories`, `PUT` and `DELETE /api/categories/{id}`)
  and refuses a name that another category has as a person reads it (the case, full-width forms and zero-width
  characters do not tell two names apart), a folder that is not absolute, an extension that another category has, a
  second category with no extensions, more than 64 categories or 64 extensions in one, and the deletion of the last
  category. The sidebar lists the categories with a count each and narrows the downloads to the one chosen; Settings
  has a Categories tab to add, change and delete them; and the new-download dialog offers the folder of the category
  the file name is in. `CategoryServiceTest` is a new suite of 268 checks.
- **A repeat of whole days keeps its clock time across a change of summer time.** "Every day at 02:00" ran at 01:00
  or 03:00 for half the year, because the next run was set a fixed number of seconds after the last. The next run is
  now worked out from the first run, on the wall clock of the task's time zone (`zone` in `POST /api/scheduler`: a name
  `java.time` knows, read only for a repeat of whole days). A time the clocks jump over runs later by the length of the
  jump, and a time they read twice runs at the first. Any other repeat is a count of seconds from the first run. The
  Scheduler's form and the new-download dialog have a time zone field (this computer's first), say what a time is here
  when the zone is another, and say when a time comes twice that day or not at all. `SchedulerTest` is a new suite of
  171 checks.
- **A download can be added paused** (`POST /api/downloads?paused=true`). It is in the list, takes no slot, and
  starts when it is resumed, by hand or by a schedule; it can be added while the core is away. The new-download
  dialog has a start choice, Now, Paused or At a set time (which adds it paused and schedules it), so "add and start
  later" is one step. If the schedule is refused, the download stays in the list, paused, and the dialog offers the
  schedule again, not a second download.
- **A folder dialog in the desktop app.** The folder fields (a new download's, a category's, the default) have a
  Browse button that opens the system's dialog at the folder written there, or at the nearest one above it that
  exists. The preload exposes a second function for it, `window.fluxdm.pickFolder(start)`.

### Changed

- Requests no longer say `Connection: close`, except with `--idle-timeout 0`: HTTP/1.1 keeps a connection unless
  told otherwise, and the core now does.
- **BREAKING:** requests to the REST API need the token and get `401` without it. STOMP clients send it as
  the `Authorization` header of the `CONNECT` frame. For `curl`:
  `-H "Authorization: Bearer $(cat ~/.fluxdm/api-token)"`. Any other client of the API, such as the browser
  extension skeleton, stops working until it sends the token.
- **BREAKING:** a request whose `Host` is not `127.0.0.1`, `localhost` or `[::1]`, or whose `Origin` is not on
  the allow-list, gets `403` even with the token. The WebSocket endpoint used to accept any origin, and CORS
  preflights now allow only the `Authorization`, `Content-Type` and `Accept` headers.
- **BREAKING:** the IPC socket moved (see Security). `fluxdm.core.socket-path` is unset by default and, when
  set, is used as given; `fluxdm-core --sock` defaults the same way. The core and the daemon must agree, so
  upgrade them together, and stop a core that is still running from an older daemon (`pkill -x fluxdm-core`):
  the new daemon does not look under `/tmp`.
- **BREAKING:** the packaged desktop app serves its page as `app://-/` from the Electron main process instead of
  opening `build/index.html` from `file://`, whose requests carry `Origin: null` and are refused by the daemon.
  Run `npm run build` in `ui/` before `npm run electron`; without a build the app now says so.
- **BREAKING:** the preload script exposes `window.fluxdm.apiToken()` and `window.fluxdm.pickFolder()` only. The
  generic `send` and `receive` channels are gone; nothing used them.
- **BREAKING, for anyone who calls `POST /api/scheduler` by hand:** a request is a `downloadId`, a `triggerAt`, a
  `repeatSecs` and a `zone`, and nothing else in it is used (it used to be the whole stored task: `id`, `enabled` and
  the run times were taken as sent). A repeat is 0 or 60 seconds to 366 days, and anything else is a `400`; a task
  for a download that is not there is a `404`, and one for a complete download a `409`.
- `npm run electron:dev` sets `NODE_ENV=development` for Electron. It used to load the production build while it
  waited for the dev server; now it shows the dev server, and ends it when the window closes.
- The segment counts in Settings and in the new-download dialog are one component (`ToggleGroup`), a named group of
  buttons that say which is on, instead of two rows made by hand.
- `npm run lint` covers `public/` as well.

### Removed

- **BREAKING:** the Video Grabber view of the desktop UI. It asked the daemon to look a page up with yt-dlp.
  FluxDM is moving to what the browser itself plays, which needs no extractor; the design is in
  [docs/VIDEO_CAPTURE.md](docs/VIDEO_CAPTURE.md). Until the capture exists, paste the address of the media
  file into **+ ADD URL**.
- **BREAKING:** `POST /api/grabber/detect` and `POST /api/grabber/grab`, and the Python service they
  forwarded to (`grabber/`: FastAPI and yt-dlp), together with the daemon's `GrabberController`,
  `GrabberService` and `PythonBridge`. The endpoints are gone (`404`). The service was a prototype that the
  daemon never started, and the log section `[grabber]` of `config/logging.conf` went with it.
- **BREAKING, for anyone who used them:** the developer tools of the packaged desktop app. No menu entry or shortcut
  opens them, the window has them switched off, and a packaged app started with a debugging switch (`--inspect*`,
  `--remote-debugging-*`) says so and quits. A packaged app also ignores `NODE_ENV=development`. Debug the UI in an
  ordinary browser against `npm start`; `npm run electron:dev` keeps Electron's menu and tools.
- Code nothing used: `electron/tray.js` (nothing created a tray), the shared components `Button`, `Tooltip` and
  `ProgressBar`, the stylesheet `styles/animations.css`, and three API wrappers that only tests called (`getOne` and
  `setLimit` in `api/downloads.js`, `getStats` in `api/stats.js`). The daemon's endpoints stay.

### Fixed

- **A schedule task could outlive its download, come back after it was deleted, or be parked by the clock.** A task
  whose download was gone counted as having run and, if it repeated, was set again for ever; a task deleted while its
  download was being resumed was saved again; and a repeating task was left waiting for a time worked out when the
  clock was ahead, so a clock that jumped far forward and was put right parked it until then. The first ends the
  task, the second reads it again under a lock before saving it, the third pulls it back to its next run (P3-13,
  P3-16, P3-17).
- **Removing a paused download that never reached the core was refused with a `503` while the core was away.** The
  daemon now records whether the core was ever sent a download (`sent_to_core`), and removes one that never was without
  asking (P3-14).
- **The time field of a schedule was left open while the schedule was being sent**, when the time zone and the repeat
  were locked: it could be changed under a request that had already been made. It is locked with them, in the
  Scheduler's form and in the new-download dialog.
- **A dialog taller than the window could not be scrolled to its top or its bottom.** `Shared/Modal` centred its box
  from the overlay, which puts as much of a tall box above the window as below it and leaves nothing to scroll to. The
  new-download dialog at "At a set time" is about 650 px tall, and in a window 560 px high it lost its title and its
  buttons. The overlay scrolls now and the box centres itself with auto margins, so a dialog that fits is where it was
  and one that does not starts at the top and can be scrolled to its end; a window narrower than a dialog shrinks it.
- **A file whose name ends in `.constructor` or `.__proto__` was given a function or an object as its type.** The type
  was looked up in a plain object, which answers for what every object has; a server chooses the name of the file
  it sends. The icon survived by luck. The lookup is a `Map` now, and `FileIcon`'s own table, which drew an empty icon
  for the string `constructor`, answers only for its own entries.
- **The borders of a download's action buttons were not drawn.** They were written as a colour with two digits added
  (`${color}55`), which is no colour once the colour is a CSS variable, so the browser dropped the whole border.
  Each tone has an edge of its own now.
- **The SCHEDULE button sat directly on the hint text under the form's fields.** It has space above it now.
- **A download from a server that cannot resume no longer retries for ever.** Such a server can only stream from
  the first byte, so when it breaks the stream the core starts again from zero. It counted every attempt that got
  16 KiB in as progress and refilled the segment's eight retries each time, so a server that always cut the stream
  at the same place kept the download reconnecting every half second, fetching the same bytes again, and the
  download never failed. Progress now has to get past the furthest point any attempt reached; a download that
  does not get further fails after eight retries, like any other. A server that can resume is not affected: each
  retry carries on after the bytes already written. Found by fuzzing with hostile servers. Against a local
  server that cuts the stream at 200,000 bytes, the old core made 220 requests in 100 s and was still going; the
  new one gives up after 9 requests, in about a minute. The behaviour suite gained 6 checks, 3 of which fail on
  the old core.
- **The C++ engine's parsers no longer trust the files they read** (the engine is not linked into the product
  yet, so nothing shipped was affected). Fuzzing and Valgrind found: a `.torrent` nested 100,000 levels deep
  overflowed the stack, as did a `Content-Disposition` file name of 30 KB or more (`std::regex` recursion; the
  core refuses a response head above 16 KB, so it never got that far); a string length near 2^64 wrapped past
  the bounds check, and numbers such as `i+5e` and `i5xe` were read as 5; a file path such as `../x` inside a
  torrent was accepted; the SHA-1 info-hash was taken from a re-encoded copy of the dictionary instead of the
  file's own bytes, so it was wrong whenever the keys were not already sorted; the last piece was always given
  the full piece length; some fields were never initialised; and the base32 decoder shifted a signed value.
  The parser now limits nesting, checks every length before it uses it, accepts only plain names as path
  components, and hashes the bytes it was given. `tests/test_engine.cpp` gained 63 checks; against the old
  code they crash the process, and 31 of the others fail.
- **`TorrentEngine::next_piece` no longer offers pieces a peer has not claimed.** A peer's bitfield that stopped
  short, or an empty one, was read as "has the rest": an empty bitfield answered piece 0, and one with three
  entries answered piece 3 once pieces 0 to 2 were done. It now offers nothing past the bitfield's end. 21 new
  checks (149 to 170); 4 of them fail on the old code. (The engine is not linked into the product yet.)
- **The engine's identity comes from the kernel's random bytes.** The peer ID came from a Mersenne Twister seeded
  with the clock, so two engines started in the same second had the same peer ID, and the periodic announce made a
  new one every 30 seconds, which a tracker sees as a new peer each time. The DHT node ID and the UDP tracker's
  transaction IDs came from a generator seeded with 32 bits. All three now come from `getrandom`, the digits of the
  peer ID are drawn without bias, the peer ID is made once, when the `PeerDiscovery` is, and kept (`peer_id()` and
  `node_id()` read them), and when the kernel has no bytes to give the announce fails with a message and no ID is
  made from anything guessable. `tests/test_engine.cpp` gained 10 checks (170 to 180); nine of ten deliberate
  breakages are caught. (The engine is not linked into the product yet.)
- **The browser extension no longer loses downloads.** It cancelled every download the browser started and handed it
  to nothing: its native-messaging host answered `ok` to every message, and nobody was listening to the extension's
  own announcement. It now offers each download to the host and cancels the browser's copy only when the host
  answers `accepted`; no host, a crashing, silent or failing host, or any other reply leaves the download with the
  browser. Downloads from private windows are never offered. The host does not answer `accepted` until it can
  pass a download on (not built yet), validates what it is sent, answers bad JSON and messages that are not objects
  instead of exiting (it quit on `{}`, `[]` and `0`), refuses frames over 64 KB instead of reading the length it was
  told, and is executable. The manifest asks only for `downloads` and `nativeMessaging`: `declarativeNetRequest`,
  `storage` and access to every site were unused, and an empty script was injected into every page. The unused
  `native_bridge.js` is gone. New: `tests/run_extension_tests.sh` (13 Node tests with a stand-in for the browser's
  API, 17 Python tests over real pipes) and an `extension` job in CI. The old script fails all 5 tests that can
  run against it, and the old host 13 of the 17.
- **Redirect targets are cleaned whole.** A redirect to an absolute address was followed as the server wrote it,
  dot segments included (`/a/./b/../c.bin`), so what the next server received depended on whether it resolved them;
  only a relative target was cleaned. The core now removes the dot segments of every address it parses, the one
  you give included. Redirects from `https` to `http` are still followed, as [SECURITY.md](SECURITY.md) says, and
  credentials still go only to the same origin. Twelve unit checks and one behaviour check fail on the old core.
- **A `Content-Range` that cannot be true is no longer believed.** `bytes 0-99/50` (a last byte past the complete
  length) was accepted and the download was sized from it: a server that sent one to the probe made the core plan a
  file of 50 bytes, then stop with "file size changed" when the plain request returned the whole file. A value like
  that (RFC 9110 section 14.4 calls it invalid), a malformed one, and two fields that disagree now leave the
  response claiming no range. The probe goes on as one plain stream and the download completes; a segment that is
  sent one ends with a range error instead of writing what it was given. A bad value used to fail the whole
  response head as a parse error. An asterisk for the length now means "not known" explicitly, and not "0 bytes".
  Fifteen unit checks and one behaviour check fail on the old core.
- **A download that does not fit on the disk no longer fills it.** On ext4 and some other file systems
  `fallocate(2)` takes the extents it can find before it finds that there are too few, and keeps them when it
  fails. The core left them where they were, so a file a little bigger than the free space was refused and the
  disk stayed full, with an empty file at the destination, until the failed download was cancelled. On a file
  system without `fallocate` (FAT, NFS before 4.2, many FUSE mounts) the core sizes the file with `ftruncate`,
  which reserves nothing, so a file that could never fit was accepted and the download ran until the disk was
  full. The core now compares the file's size with the free space before it asks for any, and refuses a file that
  cannot fit at once, saying how big it is and how much is free. When the file cannot be sized for any reason,
  whatever was taken is given back and the file is removed, and cancelling the failed download later no longer
  deletes a file somebody has put at that path in the meantime. A file system that reports no capacity, or cannot
  say, is not refused on that account. A size limit on the file-system-without-`fallocate` path now says "too
  large for this file system", as it does on the other. Found by the test for this change: against the old core a
  256 MiB allocation was left behind with an empty file at the destination. It runs through a preloaded shim
  (`tests/shim_disk.c`) that makes `fallocate` and `fstatvfs` answer the way those file systems do; of its 25
  checks, 11 fail on the old core, and 10 deliberate breakages of the fix are each caught.
- **A refused `START` no longer takes the download it names out of the core's list.** Starting an id again
  replaces the finished, failed or paused entry that has it, and the core removed that entry before it checked
  the destination, so a `START` that was then refused (because another download uses the same file) made a paused
  download vanish from the core's list, though its files stayed. Every check now comes first. The behaviour
  suite has a check for it that fails on the old order.
- **The sandbox tests no longer raise crash reports on a desktop.** Two scenarios of `tests/test_unit_sandbox.c` end
  with the kernel killing their child on purpose (a call through the 32-bit entry point, a call in the x32 range), and
  the signal, SIGSYS, dumps core. A desktop with systemd-coredump or apport takes that for a crash and records it: one
  run of the suite made 2 reports and `tests/mutation_sandbox.py` made 30, each listed by `coredumpctl`. A core size
  limit of 0 does not prevent it (when `core_pattern` names a program, the kernel starts it whatever the limit is), so
  every child of the suite now tells the kernel that it is not dumpable, which stops the dump before it begins, and
  sets the limit to 0 for machines that write core files. The suite's parent and the core itself are unchanged: a crash
  of either still leaves its dump. The suite gained 6 checks (165 in all): a child is not dumpable and has no core
  limit, what it forks is not dumpable either, and the processes that are killed leave no core dump. Against the old
  test code 2 of them fail on any machine, 5 where a handler such as systemd-coredump is set up and all 6 where core
  files are written. With such a handler in place, the old tests raised 2 and 30 reports and the new ones none.

### Security

- **The local API checks where every request comes from.** `Host` must be a loopback name, which stops DNS
  rebinding. `Origin`, when a request has one, must be on an allow-list (the React dev server and the Electron
  app by default; wildcards and `null` are refused), which stops cross-site requests and WebSocket hijacking by
  web pages. Every REST call, and the STOMP `CONNECT` frame, must carry `Authorization: Bearer <token>`: a
  random 256-bit secret in `~/.fluxdm/api-token` (mode `0600`), created on the first start. It keeps out web
  pages and other accounts, not other programs running as you. See [SECURITY.md](SECURITY.md).
- **The IPC socket no longer lives in `/tmp`.** It is `core.sock` in `$XDG_RUNTIME_DIR/fluxdm/` or, if that is
  not a private directory of yours, in `~/.fluxdm/run/`: a directory created mode `0700` and refused if it is
  a link, a file or somebody else's. Another local user can no longer plant a socket for the daemon to adopt.
- **`~/.fluxdm` is mode `0700`.** It is created that way, and an existing one that was open is closed at start.
  The database in it lists every URL and destination path.
- **The desktop app's page is confined.** It runs sandboxed without Node, under a Content-Security-Policy that lets
  it load code only from the app and talk only to the daemon (`127.0.0.1:7171`, HTTP and WebSocket); it cannot
  navigate away, open windows or be granted a permission; and only its own top-level page can ask the main process
  for the API token. See [SECURITY.md](SECURITY.md).
- **The resume file `<download>.fluxpart` is private and holds no password.** It was created with the default
  permissions (`0644` on most systems), and written through whatever its temporary name pointed to: a link
  planted at `<download>.fluxpart.tmp` in a shared folder made the core overwrite the file the link pointed to, and
  a FIFO in place of the file made the download wait for ever. It also kept the URL as given, password included.
  It is now mode `0600`, never opened through a link, refused if it is a FIFO or a folder, and the URL is stored
  without its `user:password@` part (a file from an older version, which has it, still matches). The unit suite
  grew from 272 to 343 checks, 25 of which fail on the old code and one of which hangs it; the behaviour suite
  checks the mode and the password across a real restart.
- **Error messages about a URL no longer repeat its password.** When the core refused a URL (no host, a bad port, an
  unsupported scheme, a redirect to one), its error named the URL in full, `user:password@` included, and the
  daemon logged that at WARN and kept it in the download's error message. Confirmed against the real core with
  `http://alice:hunter2@/x`. The messages now name the URL without its user information, through one helper,
  `http_url_redact`, which the resume file shares (it moved here from `resume.c`). The unit suite grew from 343
  to 377 checks, and the behaviour suite has eight new ones, four of which fail on the old core.
- **The `Host` check compares exactly what was sent.** Unicode spaces around a `Host` value were removed, and the
  Kelvin sign (U+212A) was read as a `k`, before the value was looked up. A real request is unlikely to carry
  such characters, and no way to use this was found, but only printable ASCII with spaces or tabs around it is
  accepted now.
- **The core's hardening is stated in its Makefile and read back from the binary.** The build relied on Ubuntu's
  compiler defaults for a position-independent executable and full RELRO, so another distribution's toolchain
  would have lost them without a word. `core/Makefile` now asks for each one: `-fPIE -pie`, `-z relro -z now`,
  `-z noexecstack`, the stack protector and stack-clash protection, `-fcf-protection=full` where the target has
  it, and `_FORTIFY_SOURCE=3` where gcc 12 and glibc 2.34 allow it (2 otherwise; the Makefile said 2 before).
  `tests/check_binary.sh` reads eight properties back from the built file, the test runner and CI run it, and
  `tests/test_check_binary.sh` builds a small program with one property removed at a time to show that the check
  notices each of them.
- **The core refuses new privileges and the system calls a downloader never makes.** It sets `no_new_privs` and
  installs a seccomp filter before it reads anything from outside (`core/src/sandbox.c`): no `execve`, no
  `ptrace`, no namespaces or mounts, no kernel modules, `bpf` or `io_uring`, no terminal injection, and sockets
  only of the families it uses; a call through another architecture's table ends the process. Anything else is
  allowed, so a new libc or kernel cannot break the core, and a refused call fails with `EPERM` instead of
  killing it. `--no-seccomp` or `FLUXDM_NO_SECCOMP=1` turns the filter off. A new unit suite (165 checks, built
  with and without the sanitizers) states each refused call apart from the source, and `tests/mutation_sandbox.py`
  breaks the filter 16 ways to show that it notices; the behaviour suite checks every thread of the running core
  and makes three of the refused calls from inside a download worker.
- **The core limits how many downloads run at once.** Each running download holds a thread and up to 64 sockets
  and their buffers, and nothing bounded how many a client could start: a loop in a client was enough to use up
  the memory or the descriptors of the machine. The core now refuses a `START` or `RESUME` that would make more
  than 256 running at once (`--max-downloads <n>` changes that, 1 to 4096) with an error that names the limit, and
  changes nothing else; paused, finished and failed downloads do not count. The daemon's own queue keeps to 4 by
  default, so only a client that does not use it can reach the limit. The new behaviour test (34 checks) catches
  nine of ten deliberate breakages of the logic; the tenth only changes an internal error code that the protocol
  does not carry.

## [0.1.0] - 2026-10-28

First public release. The C core and the Java daemon work end to end and are heavily tested; the
desktop UI, the browser extension and the video grabber are prototypes (see
[docs/ROADMAP.md](docs/ROADMAP.md)).

### Added

**Core (`core/`, C11)**
- Multi-segment HTTP and HTTPS downloads driven by one `epoll` loop per download: up to 64 segments,
  4 KiB-aligned boundaries, `fallocate(2)` pre-allocation, writes coalesced into 256 KiB `pwrite()`s.
- A ranged-`GET` probe that discovers size, range support and validators, follows up to 10 redirects,
  and hands its connection to a single stream when the server ignores `Range`.
- Chunked transfer-encoding, `Content-Length` and read-until-close bodies, Basic authentication from URL
  userinfo, `Accept-Encoding: identity`.
- Crash-safe resume: per-segment checkpoints every 3 s in `<file>.fluxpart`, written atomically, and a
  resume that is refused when the remote file changed (validator and size).
- Streaming MD5 and SHA-256 verification; a file that fails verification is deleted.
- Token-bucket bandwidth limiting, per download and global, adjustable at runtime.
- TLS 1.2 and later through OpenSSL with certificate and host-name (or IP) verification.
- A per-host connection gate that learns what a server tolerates from `HTTP 429` / `503`, honours
  `Retry-After`, queues segments instead of hammering, and measures patience against the host's
  silence rather than the queue. Configurable with `--patience`.
  See [docs/RATE_LIMITING.md](docs/RATE_LIMITING.md).
- Retries with jittered exponential back-off; permanent failures reported with stable error codes.
- A `User-Agent` that identifies the project (`FluxDM/0.1.0 (+https://github.com/PhillipWanjiru/Fluxdm)`)
  and `fluxdm-core --version`.

**IPC protocol v1 (`ipc/`)**
- A fixed-layout, little-endian binary protocol over a Unix socket (mode `0600`) with a 16-byte header,
  commands `START`, `PAUSE`, `RESUME`, `CANCEL`, `SET_LIMIT`, `STATUS`, `STATUS_ALL`, `SHUTDOWN`, and
  replies and events distinguished by a flag. Sizes are pinned by `_Static_assert`.
- Back-pressure: progress frames are dropped for slow clients and clients that fall hopelessly behind
  are disconnected; the core never blocks on a client.
  See [docs/IPC_PROTOCOL.md](docs/IPC_PROTOCOL.md).

**Daemon (`daemon/`, Java 21, Spring Boot 3.2)**
- REST API (`/api/downloads`, `/api/bandwidth`, `/api/stats`, `/api/health`, `/api/scheduler`,
  `/api/grabber`) and STOMP-over-WebSocket push (`/ws`, `/topic/downloads`).
- SQLite persistence, a bounded priority queue (`fluxdm.max-concurrent-downloads`), a scheduler for
  one-shot and repeating resumes.
- Core supervision: starts or adopts the core, restarts it after a crash with back-off, and reconciles
  its database with what the core is running, so interrupted downloads continue from their checkpoint.

**Engine layer (`engine/`, C++17)**
- Building blocks, built and tested standalone: segment manager, adaptive tuner, buffer manager,
  bencode and `.torrent` metadata parsing, magnet links, SHA-1, peer discovery.

**Prototypes**
- Desktop UI (React, Redux, Electron), browser extension (Manifest V3) and video grabber (FastAPI,
  yt-dlp).

**Tests and tooling**
- C unit suites under AddressSanitizer and UndefinedBehaviorSanitizer, an integration suite, a
  behaviour suite that drives the real core through scriptable mock servers, ThreadSanitizer builds,
  and Java suites that run the daemon against a scripted fake core and the real binary.
  See [docs/TESTING.md](docs/TESTING.md).
- Continuous integration (hygiene checks, build and test of the core, sanitizer builds, the daemon with a
  real Spring build, the engine layer), a release workflow that publishes a tag's changelog entry, local git
  hooks that enforce Conventional Commits and keep secrets and large files out, issue forms, a pull-request
  template, a code of conduct, and documentation ([docs/](docs)).

### Security
- TLS verification cannot be disabled; credentials in URLs are never carried to another origin; URL
  credentials and query strings are stripped from logs.
- The API is unauthenticated and does not yet validate `Host` or `Origin`; it must stay on
  `127.0.0.1`. See [SECURITY.md](SECURITY.md#known-limitations).

[Unreleased]: https://github.com/PhillipWanjiru/Fluxdm/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/PhillipWanjiru/Fluxdm/releases/tag/v0.1.0
