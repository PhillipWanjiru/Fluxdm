# Testing

A download manager's bugs live in interleavings: a reset that lands between two `pwrite()`s, a pause
that races a redirect, a server that refuses the fifth connection but not the fourth. So FluxDM is
tested in layers, from pure functions up to the whole system against hostile servers, and the layers
that touch threads and memory run under sanitizers.

- [Quick reference](#quick-reference)
- [The suites](#the-suites)
- [What the behaviour suite covers](#what-the-behaviour-suite-covers)
- [Sanitizer builds](#sanitizer-builds)
- [How the daemon is tested](#how-the-daemon-is-tested)
- [The API smoke test](#the-api-smoke-test)
- [The desktop UI](#the-desktop-ui)
- [The mock origin server](#the-mock-origin-server)
- [The video-capture design](#the-video-capture-design)
- [Test quality](#test-quality)
- [Continuous integration](#continuous-integration)
- [Writing tests](#writing-tests)

## Quick reference

```bash
sudo apt install build-essential libssl-dev python3 openjdk-21-jdk     # what the suites need

bash tests/run_all.sh              # C unit + integration + behaviour suites (several minutes)
bash tests/run_all.sh --quick      # the same, without the large throughput run
bash tests/run_all.sh --no-core    # unit tests only (seconds)
FLUXTEST_KEEPALIVE=1 python3 tests/test_core.py --quick   # the behaviour suite with every test server keeping connections alive
bash tests/check_binary.sh         # the hardening of core/fluxdm-core, read back from the file (PIE, RELRO, ...)
bash tests/test_check_binary.sh    # breaks each of those properties in turn to show that the check notices
python3 -I tests/mutation_sandbox.py  # breaks the system call filter 16 ways to show that its unit suite notices

bash tests/run_daemon_tests.sh     # Java suites (add --no-e2e to skip the real-core suite, --no-maven to skip the Maven step)
bash tests/smoke_api.sh            # the built daemon's API defences over real HTTP and WebSocket (needs the jar and the core built)
bash tests/run_engine_tests.sh     # C++ engine layer
bash tests/run_extension_tests.sh  # the browser extension: its background script and its native-messaging host

(cd ui && npm ci && npm run lint && npm test -- --watchAll=false && npm run test:electron && npm run build)   # the desktop UI

python3 tests/capture_model_check.py   # the formulas of docs/VIDEO_CAPTURE.md against brute force and simulation (a second)
python3 tests/mutation_capture.py      # breaks each of them in turn to show that the check notices (about ten seconds)

python3 tests/test_core.py -k rate_limit      # only the behaviour tests whose function name contains "rate_limit"
FLUXDM_CORE=/path/to/fluxdm-core python3 tests/test_core.py    # test another build of the core
```

`tests/run_all.sh` builds the core if `core/fluxdm-core` is missing. Every behaviour and integration
test starts its **own** core on a private socket, so a daemon or core you are running is never touched.

## The suites

| Suite | Command | Needs | What it proves |
|---|---|---|---|
| **C unit** | `make -C tests run-unit` | gcc, `libssl-dev` | Each module in isolation: error store (thread-local), token-bucket limiter (rates, burst depth, debt), streaming MD5 / SHA-256, the `.fluxpart` resume file (round trips, truncation and corruption; its mode, a password in the URL, and a link, FIFO or folder planted in its place), the host gate (policy driven by an injected clock), URL parsing and RFC 3986 reference resolution, the HTTP request builder and response-head parser (including `1xx` interim responses, chunked and `Content-Range` handling, the `Keep-Alive` header, and that a response with both `Transfer-Encoding: chunked` and a `Content-Length` is never kept), the connection pool (what it keeps, what it refuses to hand out, the order it hands out and evicts in, its caps, over real sockets and from several threads, and the rule for a kept connection that turns out to be dead), and the IPC frame encoder and incremental decoder (split, coalesced, byte-at-a-time, oversized and garbage input). Built with ASan + UBSan. |
| **Integration** | `python3 tests/test_integration.py` | python3 | A smoke test of the real core through the real IPC protocol, against a range-aware local server: the core starts and binds a private (`0600`) socket; a 1 MB download in 4 segments completes with the right SHA-256 and no `.fluxpart` left behind; `STATUS`, `STATUS_ALL`, `SET_LIMIT` and `CANCEL` (idempotent, cleans up) behave; the progress frames of a 10 MB download are flagged as events and never go backwards or past the total; the core exits cleanly on `SHUTDOWN`. |
| **Behaviour** | `python3 tests/test_core.py [--quick] [-k substring]` | python3, `openssl` CLI | The core as a black box against scriptable local HTTP and HTTPS servers. See below. |
| **Daemon** | `bash tests/run_daemon_tests.sh` | JDK 21 (Maven optional) | The Java services against a scripted fake core, and against the real core. See below. |
| **API smoke** | `bash tests/smoke_api.sh` | JDK 21, curl, python3, the built jar and core | The real daemon, started in a throw-away home directory, refuses the wrong Host, the wrong Origin and a missing or wrong token over real HTTP and WebSocket. See below. |
| **Engine** | `bash tests/run_engine_tests.sh` | g++, `libssl-dev` | The C++ engine layer: segment manager, adaptive tuner, buffer manager, bencode and `.torrent` metadata parsing, magnet links, SHA-1, peer discovery, and the identity it announces (peer and node IDs drawn from the kernel's random bytes: the form of the peer ID, 300 objects made within one second all different, every byte of a node ID varying, and a chi-square test that the digits of 20 000 peer IDs are even). Compiles directly with `g++`; no CMake needed. |
| **Extension** | `bash tests/run_extension_tests.sh` | Node.js 18+, python3 | The browser extension: its background script against a stand-in for the `chrome.*` APIs (the browser's own download is cancelled only after FluxDM accepted it; a missing, failing or silent host, or any other reply, leaves it alone; private windows are never offered; the manifest asks only for what the code uses), and its native-messaging host as a real process over Chrome's framing (bad JSON, falsy and non-object messages, oversized and truncated frames). |
| **UI** | `npm run lint`, `npm test`, `npm run test:electron`, `npm run build` in `ui/` | Node.js 20+ | The desktop UI's model, store and components with Jest, and the Electron shell's rules with `node --test`. See [The desktop UI](#the-desktop-ui). |
| **Binary hardening** | `bash tests/check_binary.sh [file]`, `bash tests/test_check_binary.sh` | binutils (`readelf`), gcc | `check_binary.sh` reads eight properties back from the built core: position-independent executable, full RELRO, non-executable stack, no text relocations, no RPATH or RUNPATH, the stack protector, fortified libc calls and, on x86-64, control-flow protection. The self-test builds a small program with everything on, which must pass, and again with one property removed at a time, each of which must fail and name it. The flags that ask for the properties are in `core/Makefile`. |
| **Sandbox** | `make -C tests unit-sandbox && tests/test_unit_sandbox && tests/test_unit_sandbox_plain`, `python3 -I tests/mutation_sandbox.py` | gcc | `no_new_privs` and the system call filter of `core/src/sandbox.c`, in a forked child per scenario (a filter cannot be taken off). Every call that must be refused is listed in the test on its own, not read from the source, and the filter's count must equal the list's. A refused call returns an errno that no kernel path produces (`ERFKILL`), so that "the filter refused it" cannot be mistaken for "the kernel would have"; the calls are made with every argument `-1`, so a missing filter would leave them harmless. Also: each `CLONE_NEW*` flag, `clone3` answering `ENOSYS` (glibc then falls back to `clone`, and thread creation still works), the socket families, `TIOCSTI` and `TIOCLINUX`, a call through the 32-bit entry point and in the x32 range (both kill the process, and the children are made undumpable first so that this raises no crash report on a desktop: a core size limit of 0 would not stop systemd-coredump or apport, which the kernel starts whatever the limit says; the suite checks their state and that the two killed leave no core dump; the kernel still logs each kill as an `audit: type=1326` line in its own log, which is not a crash report), the filter's mode in a thread and a child created afterwards, and a workload the core really does under the filter: files, `fallocate`, epoll, a TCP connection, `getaddrinfo`, threads, `fork`, signals. Built with the sanitizers (where `ptrace` must be left alone, the leak checker needs it) and plain, as shipped. `mutation_sandbox.py` changes the filter 16 ways (a call dropped, an empty namespace mask, a socket family let through, the architecture unchecked, ...) and requires the suite to fail each time. |
| **Capture design** | `python3 tests/capture_model_check.py` | python3 | The formulas of [VIDEO_CAPTURE.md](VIDEO_CAPTURE.md) (the offer threshold, the classification of parameters, range algebra, the HLS and DASH rules, the connection model, scheduling bounds, expiry, route order) against brute force, exhaustive search or simulation, and the numbers of every worked example. See [The video-capture design](#the-video-capture-design). |

## What the behaviour suite covers

Each area is one or more functions in [`tests/test_core.py`](../tests/test_core.py). Every download it
performs is verified by size and SHA-256 against the origin's file, that no `.fluxpart` is left behind,
and that progress frames never go backwards or past the total.

| Area | Scenarios |
|---|---|
| **Transfers** | File sizes against segment counts; empty files; keep-alive, chunked, unknown-length and no-`Range` servers; URL forms; redirect chains and loops; Basic authentication |
| **Integrity** | Matching and mismatching MD5 / SHA-256 (a mismatch deletes the file and discards the resume state) |
| **Failure paths** | Malformed and unsupported URLs; connection refused; DNS failure; a server that drops every request; 403, 404, 500 with retries; and the original crash: a failing `START` among running downloads |
| **Retries** | Resets mid-body, truncated bodies, back-off and the retry budget: a resumable stream cut more often than the budget allows is followed to the end, and a stream that cannot resume and always breaks at the same byte ends in an error after 8 retries (about a minute) |
| **Rate limiting** | `429` / `503` from connection caps and scripted refusals; `Retry-After`; the host gate's learned allowance; the patience clock (silence versus queueing); the `--patience` switch; probes refused repeatedly; log output reduced to one complaint and one settled line; downloads sharing a host; servers that ignore `Range`. See [RATE_LIMITING.md](RATE_LIMITING.md). |
| **Disk errors** | Destination under a regular file or under `/proc`; write failures from a file-size limit; the core survives them |
| **Download limit** | `--max-downloads` refuses 0, 4097, negative, non-numeric and missing values; with a limit of 3 and three stalled downloads, the fourth `START` is refused with a message that names the limit and is not registered; pausing one frees a slot; resuming past the limit is refused and the download stays paused; a refused `START` of a paused download's id leaves its entry; cancelling frees a slot; finished and failed downloads hold none (with a limit of 1, four downloads and a failing one run one after another); twenty stalled downloads fit the default |
| **Disk space** | Through a preload shim (`tests/shim_disk.c`) that makes `fallocate` and `fstatvfs` answer the way FAT, old NFS and FUSE mounts do, and a sparse file on the server a gigabyte bigger than the free space: a file that cannot fit is refused at once, with its size and the free space in the message, before the server has sent any of it and with nothing left at the destination; a file system that reports no capacity is not refused; `fallocate` that takes 256 MiB and then fails gives the space back and removes the file; a file that fits downloads without `fallocate`; a size limit on the sparse path gives the same message as on the other; cancelling a failed download does not delete a file put at its path since |
| **Connection reuse** | `--idle-timeout` refuses 121, negative, non-numeric, empty and missing values and takes 0, 10 and 120, and `--help` documents it. A keep-alive server and 16 MiB in 8 segments: the probe's connection carries the first segment (8 connections, not 9), all 8 are kept, no request says `Connection: close`; the same file again opens no connection, and each connection has carried requests of both downloads; another port gets its own connections and takes none of the first server's; the same server under another name is not served by the connections made for the first. A server that closes after every response, and `--idle-timeout 0`: every request has its own connection, the core keeps none, and (with 0) every request says `Connection: close`. `--idle-timeout 1` closes the idle connections after a second; the server's `Keep-Alive: timeout=2` cuts the 10 seconds to 2, while `timeout=1` and `max=0` mean the connection is not kept. A server whose idle timeout is shorter than the gap between two downloads: the dead connections are seen to be dead (the next download opens new ones) and nothing is retried. The race itself: with `tests/shim_peek.c` making the core's look at an idle connection say "all quiet", every dead connection is found out on use and replaced at once, without a retry or a back-off, and one dead connection found is not followed by the next of the 8 the pool holds. What counts as a stale connection: a kept connection closed at the request is repeated for free, a new connection closed the same way spends a retry, and so does a kept one cut off in the middle of the head of its answer. An idle connection holds no slot of the host's allowance of 128: 160 downloads in a row complete over one connection. A connection that has been given back leaves the download's event loop: while one segment is held and the server closes the other's kept connection, the core uses no CPU. A server whose `Content-Length` announces more than its `Content-Range` covers, one that sends more than it was asked for, and one that ends a chunked body after a pause: the connections they leave are not kept. A chunked body that ended at its last chunk is kept; bytes after the end of a body (a server that sends more than it said) keep the connection out of the pool; a redirect to the same server, the probe and the first segment share one connection (4 in all, not 6); a server that starts refusing with `429` is left holding none of the idle connections, and the download that finishes after it keeps none. Over HTTPS the second download reuses the first one's TLS connections. |
| **Control** | Pause, resume (also while probing), a storm of pause / resume, cancel cleanup, an interruptible probe, bandwidth limits, duplicate and reserved ids |
| **Crash recovery** | Resume after `SHUTDOWN`, `SIGTERM` and `SIGKILL`; refusal to resume when the remote file changed or the resume file is inconsistent |
| **Concurrency** | Many downloads at once; event broadcast to several clients; a second core refused on a live socket |
| **IPC robustness** | Garbage, oversized frames and bad versions; slow readers (progress dropped, then disconnected); clients vanishing mid-download; the 16-client limit |
| **HTTPS** | A throw-away local CA; verification of DNS and IP subject alternative names; a certificate from an untrusted CA, one for the wrong host name, and one that only names `localhost` when reached by IP are all refused with a TLS error **before any request is sent** |
| **Sandbox** | The shipped binary's `/proc` status: every thread, workers included, has `Seccomp: 2` and `NoNewPrivs: 1`; with `--no-seccomp` or `FLUXDM_NO_SECCOMP=1` the filter is off and `NoNewPrivs` stays; `0` or an empty variable leave it on. A preloaded probe (`tests/shim_probe.c`) makes `execve`, `unshare` and a raw-family `socket` call from a download worker: `EPERM` with the filter, the kernel's own answer without it. Every download in every variant completes with the right bytes. |
| **Resources** | No descriptor or thread leak over the whole suite; the core exits cleanly; no sanitizer, assertion or join-check report in its log |
| **Throughput** | A large transfer to catch performance regressions (skipped by `--quick`) |

## Sanitizer builds

The C unit suites are always built with AddressSanitizer and UndefinedBehaviorSanitizer. The **core**
itself can be built both ways and the behaviour suite pointed at it:

```bash
# AddressSanitizer + UBSan
make -C core clean && make -C core debug
cp core/fluxdm-core /tmp/fluxdm-core-asan
FLUXDM_CORE=/tmp/fluxdm-core-asan python3 tests/test_core.py --quick

# ThreadSanitizer (data races)
make -C core clean && make -C core tsan
cp core/fluxdm-core /tmp/fluxdm-core-tsan
FLUXDM_CORE=/tmp/fluxdm-core-tsan python3 tests/test_integration.py

make -C core clean && make -C core          # back to the release build
```

Run `make clean` between flavours: the Makefile reuses object files. The behaviour suite scans the
core's log for sanitizer reports and fails if it finds any. Sanitized binaries are slower, so use
`--quick` or `-k` to select what you run under them.

## How the daemon is tested

`tests/run_daemon_tests.sh` needs only a JDK. It runs seven suites:

| Suite | What it covers |
|---|---|
| `ApiSecurityTest` | The local API's defences, driven through stand-in servlet and message objects: the private runtime directory and the core's socket path, the token file (created atomically with mode `0600`; group- or world-readable files, symlinks and files of other users refused), the Host / Origin / token verdicts and their order, the HTTP filter (preflights, what the `/ws` exemption allows and what it must not, fixed error bodies, rate-limited logging), and the token check in the STOMP `CONNECT` frame |
| `QueueServiceTest` | Who may run: slots tracked by id, priority order, idempotent release, adoption |
| `CoreIPCClientTest` | The wire protocol from the client's side: reply versus event matching, ordering, timeouts, reconnects, protocol abuse |
| `DownloadServiceTest` | The download logic against a scripted fake core: validation, queueing, pause / resume / cancel, a download added paused (and removed without the core), error handling, recovery after a core or daemon restart, the scheduler, the bandwidth service |
| `SchedulerTest` | The schedule: what a request may hold (a repeat of 60 seconds to 366 days, a zone `java.time` knows, a download that exists and is not complete), the next run of a repeat checked against a plain day-by-day count in every zone the JDK has around every clock change from 2025 to 2027 (187,668 cases) and on 20,000 random ones, the clock changes of ten zones written out in UTC from Python's `zoneinfo`, and the tick: a task whose download is gone ends, a task deleted while its download is resumed stays deleted, a repeat that a clock jump parked is pulled back |
| `CategoryServiceTest` | The categories: what a name, a folder and an extension may be (names told apart as a person reads them, the limits, the joiners that stay), what is refused with a 400 and what with a 409, that a refused request changes nothing, and the six a first start makes, which `db/seeds/defaults.sql` lists too |
| `DaemonE2ETest` | The same classes against the **real** `fluxdm-core` and a local HTTP server: queueing, pause / resume, cancel, a download added paused (which touches neither the core nor the disk until it is resumed), checksums, `kill -9` of the core, a daemon restart that adopts the running core. About 40 s; skip with `--no-e2e`. |

**How the daemon compiles without Spring.** `tests/java/stubs/` holds minimal stand-ins for the few
Spring, Jakarta and SLF4J types the daemon's source mentions (annotations, `SimpMessagingTemplate`,
`JpaRepository`, ...). That type-checks every line of `daemon/src/main` and lets the real service classes
run, with no Maven, no jars and no network.

**What that does not cover.** The stubs are not Spring. Bean wiring, JPA and SQLite, the REST mappings
and the WebSocket endpoint are exercised only by a real build. The script's last step runs
`mvn -q -DskipTests package` when Maven is available and can reach Maven Central, and CI does the same.
The API smoke test below is what exercises Spring's side of the API defences.

## The API smoke test

`ApiSecurityTest` proves the logic of the local API's defences, but it drives the filter and the STOMP
interceptor through stand-ins, so it cannot show that Spring really puts them in front of every request.
[`tests/smoke_api.sh`](../tests/smoke_api.sh) does: it starts the built daemon (`daemon/target/fluxdm-daemon.jar`)
and the real core in a throw-away home directory, on a free port, and checks over real HTTP and a real
WebSocket that

- a request without the token, with a wrong token, or with the token under another scheme gets `401`;
- another `Host` (DNS rebinding) and another `Origin` (including `null`) get `403`, even with the token, and
  the refusal carries no CORS header, so the page that sent the request cannot read it;
- a cross-site `POST` without a preflight starts no download;
- the UI's origin is served with its CORS headers, a preflight needs no token, and a path that only pretends
  to be under `/ws` (`/ws/../api/downloads`) still needs one;
- on the WebSocket, `CONNECT` is refused without the token, and `SUBSCRIBE` and `SEND` are refused until a
  `CONNECT` with the token has succeeded, and accepted after it;
- `~/.fluxdm` and the runtime directory have mode `0700`, the token file `0600`, the core's socket is inside
  the runtime directory, and the token is not in the daemon's log;
- Spring binds what the pages send to the categories, the schedule and a paused add as the Java code expects, and
  each refusal reaches the page as the status and the message it shows: a category made, changed and deleted, a name
  or an extension that another has (a `409`), a task for a daily repeat in a time zone, a task for a download that is
  not there (a `404`), a repeat under a minute or a zone the daemon does not know (a `400`, and no task made), and a
  download added with `?paused=true`, which is answered as paused and is still paused a second later.

```bash
make -C core && mvn -f daemon/pom.xml -DskipTests package      # once
bash tests/smoke_api.sh
bash tests/smoke_api.sh --keep                                 # leave the daemon log and home directory behind
```

Most of the run is the daemon starting. It needs no network and touches nothing outside its own temporary
directory: the daemon runs with `HOME` and `user.home` pointed there, so your real `~/.fluxdm` and token are
not used. A failed run keeps that directory and prints its path.

Like the other suites, the script was checked to be able to fail. It was developed against a stand-in server
with 23 deliberately broken variants (a skipped Host check, a wrong-token check that accepts any bearer, a
token file that is group-readable, a session that forgets it authenticated, ...), and had to fail on the
matching check for every one of them. The stand-in is not part of the repository.

The part of the last bullet that covers the schedule and the paused add was written later and run against such a
stand-in too, with two faults put in (a server that ignores `?paused=` and one that takes a task for a download that
is not there), and reported both. It has not run against the real daemon, which needs Maven: its first run is
`--verify`, or CI.

## The desktop UI

Four commands in `ui/`, all run by the `ui` job in CI. None needs Electron's binary, which CI does not download
(`ELECTRON_SKIP_BINARY_DOWNLOAD=1`):

| Command | What it checks |
|---|---|
| `npm run lint` | ESLint over the sources, the tests, `electron/` and `public/`, with no warnings allowed |
| `npm test -- --watchAll=false` | The Jest suites (jsdom, React Testing Library): 1595 tests in 65 suites |
| `npm run test:electron` | The Electron shell's rules with `node --test`: 92 tests against a stand-in for Electron |
| `npm run build` | The production build, which treats lint warnings as errors (`CI=true`) |

**What the Jest tests stand on.** The pure model (the daemon's JSON and statuses to UI state, validation,
formatting, the connection decisions); the store, including the live-sync algorithm driven by a scripted STOMP
feed with duplicated, late and missing events, reconnects and failed snapshots; and the components, queried the
way a person uses them (roles, labels and text, not markup), with the API modules mocked wherever a component
calls the daemon. Time is injected, or faked only where a test is about polling.

**What the time-zone tests stand on.** The page works out which moment a time written for a time zone is
(`model/zones.js`), and the tests do not take the code's word for it. A table of fourteen zones, worked out with
Python's `zoneinfo`, gives for each time around a clock change whether it exists once, twice or not at all and, if it
exists, its moment. A spread of times is read back through the zone's clock in every zone the browser lists, and
the page's answer for the zone the computer is in is compared with the computer's own. The tests that depend on the
computer's zone were also run, once, with it set to each of eighteen zones from UTC-12 (`Etc/GMT+12`) to UTC+14
(`Pacific/Kiritimati`), among them `Asia/Kolkata`, `Pacific/Chatham`, `Pacific/Apia`, `Australia/Lord_Howe` and
`Antarctica/Troll`. That is one run per zone, from `ui/`:

```bash
TZ=Pacific/Chatham CI=true npm test -- --watchAll=false \
  src/components/Scheduler src/components/Modals/AddDownloadModal.test.jsx \
  src/model/zones.test.js src/model/tasks.test.js src/api/scheduler.test.js
```

CI runs in UTC, which cannot tell a form that starts on UTC from one that starts on the computer's zone, nor a time
shown on the computer's clock from one shown in UTC. So the tests of the form and of the dialog make the computer say
it is in Nairobi, and the test of the task card reads which clock the card asked `formatWhen` for, instead of reading
the time it printed.

**What the colour tests read.** jsdom cannot resolve `var(--x)`, so a test cannot ask a component what colour it
drew. Instead `styles/colours.test.js` reads the stylesheet and every source file. It parses `tokens.css` and
resolves each name for both looks; checks every pair that is drawn (text on each surface, each tone on its tint, the
edge of a field, the focus ring, a bar on its track, the text on the green button) against WCAG 2.1 AA, 4.5 : 1 for
text and 3 : 1 for the rest; and scans the sources for a colour typed outside `tokens.css`, a name that is used and
not defined or defined and not used, a colour made by adding digits to a name (which is no colour once the name is a
variable), a `color-scheme` set anywhere else, and an `outline` that hides the focus ring. Each scan has a test of
its own pattern, so it is known to find what it looks for. `themeInit.test.js` runs `public/theme-init.js` and
the app's own decision side by side for every kind of kept value, and `index.test.js` checks that the look is on the
page before the first render. Where a test has to know whether a component asked for the look of a fault, it reads a
style that jsdom does keep (the dashed edge that `DownloadItem.test.jsx` reads) or, as `ScheduleFields.test.jsx`
does, puts in the place of the look one that says only whether a fault was asked for, in such a style.

**What the Electron tests stand on.** `shell.js` takes Electron as an argument, so the tests hand it a stand-in
that records what it is asked to do and then call the callbacks it registered, as Electron would: the window's
`webPreferences`, the refusal of navigations, redirects, new windows, webviews and permissions, who is given the
token, what `app://` requests are answered with. `security.js` and `appProtocol.js` have no Electron in them at
all: the policy string, which addresses are the app's own, and the spellings of a path (`..`, `%2e%2e`, `%2f`,
backslash, NUL, bad escapes) that must never reach outside the build directory.

**How those tests were validated.** Passing tests only matter if they can fail, so each rule of the shell is broken
on purpose, one at a time, in a copy of `ui/electron`, and the tests have to notice: the policy's directives, who
counts as the app's own page, which paths are refused, the window's switches, who is given the token, what the
preload exposes, what counts as a debugging switch, and when the app counts as packaged.
[`tests/mutation_electron.py`](../tests/mutation_electron.py) does it: 105 changes, about a minute. It is not part of
CI, because every entry quotes the source it changes, so after a refactor it says which entries no longer apply. 104
are caught. The other is a second check on the resolved path that no input can reach, because the first already
refuses every spelling; it stays as defence in depth. When the script reports a
survivor, that rule has no test: write one. The first run reported four, and those tests are in the suite.

**What is not covered, and how it was checked instead.**

- *The real daemon.* The UI is tested against the API as documented in the README and exercised by
  `tests/smoke_api.sh`, not against a running daemon, and CI does not run it against one. It has been run by
  hand: the built page, served by Electron 29.4.6 as `app://-/`, connected to the real daemon on Ubuntu over
  STOMP (so the daemon answers SockJS's credentialed `GET /ws/info` from that origin), listed the downloads the
  daemon already had, and a download finished. An end-to-end job that starts the daemon the `daemon` job
  already builds and drives the built page in a browser is on the roadmap's audit list.
- *Electron itself.* The stand-in proves the wiring, not Electron's behaviour. During development the production
  build was served with exactly the headers the shell sends and driven in real Chromium against a stand-in daemon
  that enforces the same Host, Origin and token rules: the page, its styles, the live feed, pause and resume and the
  global limit work under the policy, and fourteen things it must refuse (inline script, a
  script, fetch, WebSocket, image, frame and font from elsewhere, an inline style, a `<style>` element, `<base>`,
  a form post, a plug-in, `eval`) are refused. That check is not in the repository. After upgrading Electron, run
  `npm run electron` once with the daemon up and look at the console.
- *What jsdom cannot see.* jsdom does no layout, so a test cannot tell a dialog that can be scrolled to its end from one
  that is cut off, and a test of a style says what the code asks for, not what a browser makes of it. The Scheduler's
  form and the new-download dialog were driven in real Chromium against a stand-in daemon, in both looks, with the
  computer set to Nairobi and the window at its usual size and at 800 by 560: 122 checks. In the small window the
  dialog, 650 px tall, was cut off at its top and its bottom and could not be scrolled, which is how the fault in
  `Shared/Modal` was found (`Modal.test.jsx` keeps its fix from being undone). That check is not in the repository.

## The mock origin server

[`tests/fluxtest.py`](../tests/fluxtest.py) provides the scriptable HTTP(S) origin (`Site`), a process
manager for the core under test (`Core`: private socket, log capture, descriptor and thread counts) and a
minimal IPC client (`Conn`) that also checks the protocol's own invariants as it goes: replies are not
flagged as events, events are, and no frame is corrupt. A `Site` can:

- serve files with or without `Range`, with keep-alive, chunked or unknown-length bodies, at a chosen
  chunk size and delay per chunk;
- cap concurrent connections (`max_active`) and answer the surplus with `429` or `503` plus
  `Retry-After` (`limit_status`), after a pause if asked (`limit_delay`: a server across a network takes
  a moment to say no, so a client's whole burst is on the wire before the first refusal comes back; on
  loopback an instant refusal races the burst and the count depends on scheduling);
- hold every connection open after N bytes until an event is set (`hold_after`, `release`);
- keep connections alive (`keepalive=True`; every `Site` does with `FLUXTEST_KEEPALIVE=1`), close an idle one after
  a time (`idle_timeout`), say `Keep-Alive: timeout=…, max=…` (`ka_hint`), send bytes after the end of a body
  (`trailing`, `trailing_delay`), and count the connections it has accepted and the requests each carried
  (`conn_count`, `conn_requests`); `Core.site_sockets` counts the core's open sockets to a server, from `/proc`,
  and `Core.cpu_seconds` the CPU time the core has used;
- be a server whose two framings disagree: `pad` announces more in a `206`'s `Content-Length` than its
  `Content-Range` covers, `overshoot` sends more than was asked for, and `late` sends those extra bytes (and the last
  chunk of a chunked body) a moment after the rest, so that a client that has read all it asked for has not yet seen
  them;
- follow a **script** of per-request behaviours (`script=[None, None, (429, None), ...]`: serve, answer with a
  status, `("reset", N)` mid-body, `("drop",)` close without a word, `("cut", N)` send N bytes of the head and
  reset, `("hold", N)` stall the body until released), redirect, demand Basic credentials, drop or reject `HEAD`,
  and serve a different `ETag` or `Last-Modified`;
- record every request with its timing, so tests can assert on what the server *saw* (peak
  concurrency, refusals, spacing between retries), not only on what the client reported.

TLS tests generate a throw-away CA and certificates with the `openssl` command-line tool.

## The video-capture design

[VIDEO_CAPTURE.md](VIDEO_CAPTURE.md) is a design, and most of it is mathematics: a decision threshold, a
classifier, interval algebra, the rules of two streaming formats, a model of how many connections to open,
scheduling bounds. A formula in a document can be wrong in ways nobody notices until the code written from
it is, so [`tests/capture_model_check.py`](../tests/capture_model_check.py) runs each one against something
that does not share its reasoning:

| Checks | What they pin | Compared with |
|---|---|---|
| `C01`–`C02` | The offer threshold; the posterior as prior odds times likelihood ratios | The expected costs, drawn at random; the direct product form |
| `C03`–`C05` | The variability of a parameter; position parameters; interval union, gaps and the requests to fill them | The √m relation; shuffled tilings with holes and overlaps; a byte-by-byte bitmap |
| `C06`–`C11` | HLS byte ranges, the default IV, target duration, bandwidth bounds; DASH timelines; the skew between two tracks | Hand-written big-endian bytes; expansion by hand; random segment grids |
| `C12`–`C16` | The chunk size for a target efficiency; concavity, break-even and the best number of connections; list-scheduling bounds; the assembly rule; the in-order window | A brute-force search over every connection count; exhaustive search over assignments; a simulation of connections |
| `C17`–`C20` | Refreshes under a lifetime; the order of routes; the estimate of a route's success; coverage by playback | A walk through the transfer; every permutation; Simpson's rule; a bitmap of ticks |

It is standard-library Python and deterministic (each check seeds its generator from its id), and it takes
about a second. `-k TEXT` selects checks by id or title, and `--list` prints each with the section it pins.
Every worked example of the document (`E1`–`E9`) is asserted in the check, with the numbers the text gives.

**How it was validated.** [`tests/mutation_capture.py`](../tests/mutation_capture.py) breaks 23 formulas one at
a time in a private copy of the check (the costs of the threshold swapped, a one-byte hole tolerated, the IV
in little-endian order, the roles of the two tracks swapped in the skew bound, a scheduler that picks the
busiest connection, ...) and requires the check that pins each one to fail. All 23 are caught. Unlike the one
for the Electron shell, this one is part of CI, because it takes about ten seconds. Every entry quotes the
line it changes, so after a refactor the script says which entries no longer apply.

## Test quality

Passing tests only matter if they can fail. For the rate-limiting code, the host gate in particular,
the tests were validated by **mutation**: dozens of deliberate one-line bugs (ignoring `Retry-After`,
dropping the allowance cut, starting the patience clock at the wrong moment, not counting the adopted
probe connection, leaking a slot on release, comparing host names case-sensitively, ...) were injected
one at a time into a copy of the source, and the relevant suites had to fail for every one. A mutant
that survived was either a missing test (which was then written) or an equivalent change that cannot
alter behaviour (which was recorded as such). The daemon's queue, reconcile and validation logic got the
same treatment. The mutation script for them was a one-off development tool and is not part of the repository;
the tests it drove are. (The ones for the Electron shell and for the capture design's formulas are kept; see
[The desktop UI](#the-desktop-ui) and [The video-capture design](#the-video-capture-design).)

Other practices that keep the suites honest:

- **Assertions on what the server saw.** A client that claims "I waited politely" is checked against the
  server's own request log.
- **No sleeps as synchronisation where an event exists.** Tests wait on conditions (a download
  reaching a state, the server's `release` event) with generous upper bounds; lower bounds come from
  server-side delays, so a slow machine makes tests slower, not flaky.
- **Each test starts from a clean slate**: private temp directory, private socket, its own core where
  global state (the host gate, the patience) matters.

## Continuous integration

Every push and pull request runs [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) on a clean
Ubuntu runner:

| Job | Runs |
|---|---|
| **hygiene** | ShellCheck over every shell script; the git-hook tests (`.github/scripts/test-hooks.sh`); the capture design's formula check and its mutation check; the Conventional Commits check over the commits of the push or pull request |
| **core** | Release build of the core; the four C unit suites (ASan + UBSan, and the sandbox suite also without them); the hardening of the built binary, read back from the file; the integration suite; the behaviour suite (`--quick`); the sandbox mutation check |
| **core-sanitizers** | The core built with ASan + UBSan, then with ThreadSanitizer, each driven by the integration suite; `UBSAN_OPTIONS` and `TSAN_OPTIONS` are set to `halt_on_error=1`, so a report ends the run instead of scrolling past |
| **daemon** | `mvn package` (compiles the daemon against real Spring and runs the build), the Java suites including the end-to-end suite against the real core, and the API smoke test against the jar that was just built |
| **engine** | The C++ engine build and its tests |
| **ui** | `npm ci` (no Electron binary), lint, the Jest suites, the Electron shell tests and the production build |
| **extension** | `tests/run_extension_tests.sh`: the background script under `node --test`, the native host under `unittest` |

The commands in the workflow are the same ones documented above; run them locally to reproduce a CI
failure.

Pushing a tag such as `v0.2.0` runs [`.github/workflows/release.yml`](../.github/workflows/release.yml),
which publishes a GitHub release whose notes are the matching section of
[CHANGELOG.md](../CHANGELOG.md) (`.github/scripts/release-notes.sh`). A tag without a changelog entry
fails that workflow.

## Writing tests

- **A bug fix starts with a test that fails.** Put it at the lowest layer that can express the bug:
  a unit test if one function misbehaves, a behaviour test if it takes a hostile server to show it.
- **Behaviour tests** are plain functions named `test_*` in `tests/test_core.py`, registered in the
  `TESTS` list. Use `expect(condition, "what should be true")` for every check; give each scenario its own
  file names and download ids (`nid()`); stop every `Site` you start.
- **Unit tests** use the tiny macro framework at the top of each `test_unit*.c`; add them to the
  suite that already links the module.
- Keep tests deterministic: inject the clock where the code allows it (the host gate does), script the
  server instead of racing it, and avoid fixed sleeps.
- Run the layers you touched, then `bash tests/run_all.sh`, before you push.
