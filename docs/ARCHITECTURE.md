# Architecture

How FluxDM is put together, and why. Numbers in this document name the constant that defines them,
so they can be checked against the source (`core/include/*.h`, `core/src/*.c`).

- [1. System context](#1-system-context)
- [2. The C core](#2-the-c-core)
- [3. The Java daemon](#3-the-java-daemon)
- [4. The desktop UI](#4-the-desktop-ui)
- [5. Failure handling](#5-failure-handling)
- [6. Design decisions](#6-design-decisions)
- [7. Security model](#7-security-model)

## 1. System context

```mermaid
flowchart LR
    subgraph clients ["Clients"]
        UI["Desktop UI<br/>(React + Electron)"]
        EXT["Browser extension<br/>(MV3, prototype)"]
        CLI["curl / scripts"]
    end

    subgraph daemon ["Java daemon (Spring Boot, 127.0.0.1:7171)"]
        REST["REST controllers<br/>/api/*"]
        STOMP["STOMP over SockJS<br/>/ws"]
        DS["DownloadService"]
        QS["QueueService"]
        SS["SchedulerService"]
        BR["IPCBridgeService<br/>CoreIPCClient"]
        DB[("SQLite<br/>~/.fluxdm/fluxdm.db")]
    end

    subgraph core ["fluxdm-core (C11)"]
        IPC["IPC thread<br/>registry owner"]
        W["worker thread<br/>one per download"]
        GATE["per-host gate"]
    end

    ORIGIN(("HTTP / HTTPS<br/>origin servers"))

    UI --> REST
    UI <--> STOMP
    EXT -.-> REST
    CLI --> REST
    REST --> DS
    DS --> QS
    DS --> DB
    SS --> DS
    DS --> BR
    DS --> STOMP
    BR <-->|"Unix socket, binary frames, protocol v1"| IPC
    IPC --> W
    W --> GATE
    W <--> ORIGIN
```

| Component | Owns | Does not own |
|---|---|---|
| **Core** (`core/`) | Sockets, TLS, HTTP framing, byte ranges, segment scheduling, disk writes, resume files, bandwidth limiting, per-host connection policy | Persistence, queueing, scheduling, anything user-facing |
| **Daemon** (`daemon/`) | The REST / STOMP API, the database, the concurrency queue, scheduled resumes, supervising the core, recovery after restarts | The transfer itself |
| **IPC protocol** (`ipc/`) | The contract between the two (see [IPC_PROTOCOL.md](IPC_PROTOCOL.md)) | |
| **Engine layer** (`engine/`) | C++17 building blocks: adaptive tuner, buffer manager, segment manager, bencode / metadata parser, peer discovery | Not linked into the core yet; built and unit-tested standalone |
| **Desktop UI** (`ui/`) | Showing the daemon's state and sending it commands: downloads, schedule, the global limit; the Electron shell that hosts it (see [section 4](#4-the-desktop-ui)) | Any download logic: it is a client of the daemon's API |
| **Browser extension** | A prototype of the hand-off from the browser; video capture is designed in [VIDEO_CAPTURE.md](VIDEO_CAPTURE.md) | Not wired in yet |

The split is deliberate. The transfer path is where latency, memory and system-call overhead matter, so
it is C with no runtime between it and the kernel. Everything that benefits from a mature ecosystem
(HTTP API, persistence, WebSocket push, scheduling) is Java. The two meet at one narrow, versioned,
tested seam.

## 2. The C core

### 2.1 Threads

| Thread | Count | Responsibility |
|---|---|---|
| **IPC thread** | 1 | Runs the `epoll` loop over the listening socket, up to 16 client connections (`FLUX_IPC_MAX_CLIENTS`) and a wake-up `eventfd`. Reads commands, owns the download registry, replies to commands. |
| **Worker** | 1 per running download (at most 256; `--max-downloads`) | Probes, prepares, then drives all segments of its download from one `epoll` loop. Pushes events (progress, completion, asynchronous errors) into the client output queues. |

The rules that follow from this:

- **Segment code takes no locks.** All segments of a download are driven by that download's one
  worker thread. Cross-thread state (`state`, `downloaded_bytes`, `total_size`, pause and stop
  requests) is touched only through acquire / release atomics.
- **The IPC thread is the sole owner of the registry.** It joins and frees finished downloads
  (`flux_registry_reap`, once a second, after `FLUX_DL_RETAIN_MS` = 10 min so a client can still ask
  about a download that just finished), so a worker never frees itself and an id lookup is always safe
  to dereference. The registry is a 1024-bucket hash table (`FLUX_REG_BUCKETS`).
- **The only state shared between downloads** is the per-host gate ([RATE_LIMITING.md](RATE_LIMITING.md))
  and the global token bucket, each behind one mutex that is held for a few instructions at a time.
- **Workers never block on a slow client.** Every frame goes through a per-client output queue and
  is appended whole under that client's lock, so frames from different threads cannot interleave.
  Above `FLUX_IPC_OUT_SOFT` (256 KiB) progress frames are dropped, because the next one supersedes
  them. Above `FLUX_IPC_OUT_HARD` (8 MiB) the client is disconnected.

### 2.2 The life of a download

```mermaid
stateDiagram-v2
    [*] --> Idle: flux_dl_start (registered, not launched)
    Idle --> Probing: flux_dl_launch
    Probing --> Running: file discovered, segments laid out
    Probing --> Failed: probe error
    Running --> Complete: every segment complete, checksum verified
    Running --> Paused: pause (buffers flushed, checkpoint written)
    Running --> Failed: unrecoverable error (checkpoint kept)
    Running --> Cancelled: cancel (partial file and resume state deleted)
    Paused --> Probing: resume (new worker, re-probe, continue from checkpoint)
    Failed --> Probing: resume
    Complete --> [*]
    Cancelled --> [*]
```

A `START` is acknowledged before the worker is launched, so a client always sees the `OK` first and
the events after. A pause that has not yet taken effect can be withdrawn by an immediate resume.

**Probe.** One ranged `GET` with `Range: bytes=0-0` discovers the size, whether ranges are supported,
the validators (`ETag`, `Last-Modified`), the final URL after up to `HTTP_MAX_REDIRECTS` = 10
redirects, and the peer address. It is a ranged GET and not a `HEAD` because some servers drop or
mishandle `HEAD`. It runs on `poll()` loops that also watch the worker's wake-up `eventfd`, so a pause
or cancel interrupts it immediately; DNS resolution is the one blocking call. Transient failures get
`PROBE_ATTEMPTS` = 4 tries. A server that answers `429` / `503` is waited for as long as the patience
allows rather than failed (see [RATE_LIMITING.md](RATE_LIMITING.md)). When the server ignores `Range`
and answers `200`, the probe's connection is adopted by a single segment, so the body that was
already in flight is not thrown away. Otherwise the probe's connection is not wasted either: the one byte it
asked for, a redirect's empty body or a short error page is read to its end and the connection is given to the
pool (2.4), where the first segment finds it; a redirect to the same server is then followed over the same
connection.

**Prepare.** Decide whether the partial file on disk can be resumed (2.5), open the output, compare
its size with the free space, reserve the whole size with `fallocate(2)` (so a file that cannot fit is
refused at the start, and the file stays contiguous), and lay out the segments (2.3). The free space is
looked at first because `fallocate` on ext4 and others takes the extents it can find before it finds
there are too few, and keeps them when it fails, and because a file system without `fallocate` (FAT, NFS
before 4.2, many FUSE mounts) gets a sparse file from `ftruncate`, which reserves nothing. A file system
that reports no capacity is not refused. When the file cannot be sized, the output file is truncated,
closed and removed, so the destination is as it was and the space is free again.

**Run.** Drive the segments from one `epoll` loop. Every `FLUX_PROGRESS_INTERVAL_MS` = 250 ms emit a
progress event and take a speed sample. Every `FLUX_RESUME_SAVE_MS` = 3 s write a checkpoint.

**Finish.** Exactly one of: *complete* (flush, verify the checksum if one was supplied, delete the
resume state, emit `COMPLETE`), *pause* (flush, checkpoint), *stop* (cancel: delete the partial file
and resume state), or *fail* (flush, checkpoint, emit `ERROR`). A finished download's output file is
never touched afterwards, not even by a later cancel.

### 2.3 Segments

A download of `total` bytes is split into `n` segments, each owning one byte range and one
connection:

```
n = min(requested, 64, total / 256 KiB)        requested defaults to 8
n = 1                                          if the server has no range support or the size is unknown
chunk = total / n, rounded down to a multiple of 4 KiB (when n > 1)
segment i covers [i * chunk, (i + 1) * chunk - 1]; the last one runs to the end
```

The `256 KiB` floor (`FLUX_MIN_SEGMENT_BYTES`) stops a small file from being shredded into pointless
connections, and the `4 KiB` alignment (`ALIGN_SEG`) keeps every segment's writes on page boundaries.

Every segment obeys one accounting rule, and everything else hangs off it:

```
received = written + wbuf_len
```

`written` bytes are in the file; `wbuf_len` bytes are in the write buffer, waiting for the next
`pwrite()`. The next byte a segment expects belongs at file offset `range_start + received`, and a
re-request after a failure always starts there. Using `written` alone would download the buffered
bytes twice and count them twice.

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Connecting: gate grants a slot
    Pending --> Requesting: gate grants a slot, a kept connection is waiting (2.4)
    Pending --> Retrying: gate says wait
    Connecting --> TLS: TCP up (https)
    Connecting --> Requesting: TCP up (http)
    TLS --> Requesting
    Requesting --> Headers
    Headers --> Body: 200 / 206
    Headers --> Retrying: 429 / 503 (patience, not retries)
    Headers --> Retrying: redirect (immediately, to the new target)
    Body --> Throttled: bandwidth limiter
    Throttled --> Body
    Body --> Complete: range fully written (the connection goes back to the pool, 2.4)
    Body --> Retrying: reset, timeout, short body
    Connecting --> Retrying: connect failed
    Retrying --> Pending: back-off elapsed
    Retrying --> Error: retries or patience exhausted
    Complete --> [*]
    Error --> [*]
```

**Disk I/O.** Segments read from their socket into a buffer and flush it with `pwrite()` at the
segment's own offset whenever it reaches `FLUX_WRITE_BUF_CAP` (256 KiB), when the body ends, and at
least once per `SEG_FLUSH_IDLE_MS` (1 s) even when it is not full. No segment ever seeks, so all of
them can share one file descriptor. Each pump call reads at most `SEG_PUMP_BUDGET` (1 MiB) and then
yields, so one fast connection cannot starve its siblings. A connection that delivers nothing for
`FLUX_CONN_RECV_TOMS` (30 s) counts as failed; connecting is allowed `FLUX_CONN_CONNECT_TOMS` (10 s).

**Failure handling.** An ordinary failure (reset, timeout, truncated body, a retryable `5xx`) retries
with exponential back-off from `SEG_BACKOFF_BASE_MS` (500 ms) up to `SEG_BACKOFF_MAX_MS` (15 s) with
jitter derived from the segment index, so siblings do not come back in lockstep, and a longer
`Retry-After` wins over the computed delay. A segment gives up after `SEG_MAX_RETRIES` (8) failures
*without progress*: an attempt that gets `SEG_RETRY_RESET_BYTES` (16 KiB) beyond the furthest point any
attempt reached forgives the earlier failures. (A server that cannot resume starts every attempt again at
byte 0, so for it that means getting further than any attempt before; measured against the last attempt, a
stream that always breaks at the same byte would be forgiven every time and retried for ever.)
Certificate errors and responses that cannot be right (a non-retryable `4xx`, the wrong byte range,
a size that differs from the probe's) are fatal at once. A `429` / `503` is not a fault of the
connection and does not spend a retry; the host gate handles it with its own time budget. A redirect
seen by one segment moves the whole download to the new target, and its siblings retry against it
straight away. The first segment to fail for good fails the download: the other segments are halted,
their buffers flushed and the checkpoint written, so the download ends in `ERROR` with its progress
kept and can be resumed.

### 2.4 HTTP and TLS

- HTTP/1.1 with `Content-Length`, chunked transfer-encoding (decoded by a small state machine in the
  segment), `Accept-Encoding: identity` so byte offsets mean what they say, redirects (301, 302, 303,
  307, 308), and Basic authentication from URL userinfo. Response heads are capped at
  `HTTP_MAX_HEADER_LEN` (16 KiB).
- HTTPS through OpenSSL: TLS 1.2 minimum, `SSL_VERIFY_PEER` against the system trust store, and
  hostname verification (`SSL_set1_host`) or IP verification for literal addresses. There is no
  option to switch verification off.
- A response that does not match the request is refused rather than written into the file: a `206`
  whose `Content-Range` starts elsewhere, a plain `200` to a ranged request, or a total size that
  differs from the probe's all end the segment with a `RANGE` error.
- Log lines never contain URL credentials or query strings: signed URLs carry their secrets there. Error
  messages about a URL (which the daemon logs and the UI shows) name it without its `user:password@`
  part (`http_url_redact`).

**Connection reuse.** Requests do not say `Connection: close`. A connection whose response has been read to its
very end goes into a process-wide pool (`flux_pool_*` in `connection.c`, one mutex) and the next request to the
same server takes it, which saves the TCP connect, the TLS handshake and the slow start of a new connection. That
serves the probe's connection to the first segment (8 segments take 8 connections, not 9), a redirect to the same
server, a retry, and the second download from the same site.

- *What is kept.* Only a connection the server means to keep (HTTP/1.1 without `Connection: close`, or HTTP/1.0
  with `keep-alive`) whose body ended exactly where its framing said: the `Content-Length` reached, or the last
  chunk read (never waited for: a ranged chunked body whose last chunk has not come by the time the range is
  complete is not kept), with nothing left in the buffer. A body that ends when the peer closes, a `206` whose `Content-Length` contradicts its
  `Content-Range`, and a server that says it is closing (`Keep-Alive: max=0`, or a `timeout` of a second or less,
  too short to be worth it) keep the connection out of the pool.
- *The key.* Host name (not case-sensitive), port and scheme; and the peer address too when the download has
  pinned one, so a download's segments stay on the address that worked for its probe. A connection made for
  `localhost` is not used for `127.0.0.1`, and a TLS connection, verified against its host name when it was made,
  is not used for another.
- *How long and how many.* `--idle-timeout` seconds (default 10, at most 120, `0` = off), cut to the server's own
  `Keep-Alive: timeout` less a fifth of it (at least a second). At most 8 idle connections per server and 64 in
  all; when one is over, the one that has been idle longest is closed. The IPC loop closes the expired ones every
  second. An idle connection holds no slot of the host gate ([RATE_LIMITING.md](RATE_LIMITING.md)): the slot is taken before a
  connection is, and given back when it goes idle.
- *Looked at before it is trusted.* A server closes an idle connection whenever it likes, so a connection is looked
  at when it is taken: a peer that has hung up, or has sent anything at all (nobody asked), is closed and the next
  one is tried. For a plain connection the look is `recv(MSG_PEEK)`; over TLS the TLS layer is asked instead,
  because the socket also carries records that are not data (TLS 1.3 session tickets) and a raw peek would see them.
- *When the look is not enough.* A server may close the connection in the moment between the look and the
  request, which no look can rule out. It shows as a request that cannot be sent, or as a connection that closes
  before the first byte of the answer. That is repeated at once on a new connection, without spending a retry or
  waiting, and the segment's next attempt skips the pool (the rest of what it holds was idle as long). One rule
  decides it for the probe and the segments alike (`flux_conn_went_stale`): a kept connection, no byte of the
  answer, and not a timeout. A timeout is not this: a server that was reached and said nothing has closed nothing,
  and that is an ordinary retry. Nor is the same failure on a connection that was just made, or on a kept one once
  the answer has begun: those are the server's, and each spends a retry.
- *Not for a server that is rationing.* A `429` or `503` closes the connections kept for that server, and while its
  allowance is below the open one or a `Retry-After` pause runs, finished connections are closed rather than kept.
- *What cannot be caught.* A server that sends more than it said, after the connection has been checked and
  before it is used, is answered by its own stray bytes; the response is checked like any other (status, byte
  range, size), so the download fails with a clear message and nothing wrong is written.

### 2.5 Resume

Per-download state lives next to the output file in `<file>.fluxpart`:

| Offset | Content |
|---|---|
| 0 | 128-byte header: magic `FLXP`, version, download id, segment count, total size, checksum type and value, **validator**, padding |
| 128 | one 32-byte entry per segment: `range_start`, `range_end`, `written`, status |
| after | `u16 url_len` + URL, `u16 path_len` + path |

- **Atomic.** Saved to `<file>.fluxpart.tmp`, then `rename(2)`d over the old file, so a crash
  leaves either the previous checkpoint or the new one, never a torn file.
- **Private.** The file sits in a folder that other accounts may read or write, so it is created mode
  `0600` (whatever the umask), and the temporary file is created with `O_EXCL | O_NOFOLLOW` after any
  leftover of a crash was removed: a link planted at that name is not followed, and what it points to is
  not overwritten. Loading refuses a link, a FIFO, a device or a folder in its place without waiting on it.
- **No password.** The URL is stored without its `user:password@` part (`http_url_redact`), and a
  stored URL is compared with the current one in that form, so a file written before this change, which
  kept the password, still matches, and so does a resume after the password was corrected.
- **Validator.** An FNV-1a hash of `Last-Modified` (else a strong `ETag`), mixed with the file size.
  A resume is refused when it no longer matches: the remote file changed and the bytes on disk would
  be a splice of two versions.
- **What is checked before reuse.** The server supports ranges; the size matches; the validator
  matches; the URL matches, user name and password aside (or differs only in its query *and* the
  validators vouch for it, which covers refreshed signed URLs); the segment table is contiguous, covers `[0, total)` exactly, and no
  segment claims more than its range; the partial file exists, is a regular file, and has the right
  size. Anything else starts the download over, and the log says why.
- **Cost of a crash.** At most `FLUX_RESUME_SAVE_MS` (3 s) of progress per segment is repeated. Because
  the file is pre-allocated and every write is positional, repeating a range overwrites the same
  bytes and is harmless.

### 2.6 Bandwidth limiting

A token bucket per download and one global bucket, adjustable at runtime (`CMD_SET_LIMIT`; id 0 is the
global limit). Segments **charge** bytes that have already been received instead of asking permission
first (`flux_bw_charge`): by the time a read returns, the bytes are in our buffer, so the honest
accounting is to record them and delay the *next* read. A shortfall becomes debt that later refills
repay, and the long-run rate converges on the configured one. Downloads use a 250 ms bucket depth
(`DL_BW_BURST_MS`), so a small file under a limit is held to the limit from its first byte instead of
arriving in one burst. A throttled segment parks in `Throttled` and costs nothing until its timer
fires.

### 2.7 Errors

Every failure sets a thread-local error (`flux_set_error`) with a code and a formatted message, and
the core maps its internal codes to the stable wire codes in the protocol (invalid URL, network,
timeout, disk, TLS, not found, forbidden, server, range, checksum, internal). Messages are cut at
UTF-8 character boundaries when they exceed the fixed 124-byte field.

## 3. The Java daemon

### 3.1 Services

| Class | Role |
|---|---|
| `DownloadService` | The download logic: REST requests in, commands to the core out, core events back into the database and out over STOMP. |
| `QueueService` | Bounded concurrency (`fluxdm.max-concurrent-downloads`). Pure bookkeeping: it never starts anything and holds no lock while the caller talks to the core. |
| `CoreIPCClient` | The persistent Unix-socket client: frame codec, reply matching, event dispatch. |
| `IPCBridgeService` | Finds, adopts or spawns the core, supervises it, shuts it down. |
| `SchedulerService` | Resumes a download at a `triggerAt` time, optionally repeating. A repeat of whole days is counted on the wall clock of the task's time zone, and from the first run, never from the moment of looking (`Recurrence`, which has no dependencies); any other repeat is a count of seconds. |
| `BandwidthService` | The daemon-wide speed limit. |
| `CategoryService` | The categories: a name, a default folder and the extensions that put a file in one. It keeps the list and says what a category may hold (4.6); it does not sort downloads. |

### 3.2 Starting a download

```mermaid
sequenceDiagram
    participant C as Client
    participant D as DownloadService
    participant Q as QueueService
    participant I as CoreIPCClient
    participant K as fluxdm-core

    C->>D: POST /api/downloads
    D->>D: validate, insert row (PENDING)
    Note over D: with ?paused=true: insert it as PAUSED and stop here.<br/>No slot, no line, nothing sent to the core.<br/>A resume later sends the START.
    D->>Q: submit(id, priority)
    Q-->>D: ADMITTED (or QUEUED)
    D->>I: START(id, url, path, segments, limit, checksum)
    I->>K: CMD_START frame
    K-->>I: RSP_OK (a reply: no EVENT flag)
    I-->>D: AckResult ok
    D->>D: PENDING to RUNNING
    K-)I: RSP_PROGRESS (EVENT), every 250 ms
    I-)D: onProgress (coalesced)
    D-)C: STOMP /topic/downloads/{id}
    K-)I: RSP_COMPLETE (EVENT)
    I-)D: onComplete
    D->>Q: release(id)
    Q-->>D: next waiting download to launch
    D-)C: STOMP status DONE
```

### 3.3 Rules that keep the pieces in step

1. **One state lock, never held across IPC.** `DownloadService` guards every database
   read-modify-write together with the slot bookkeeping it belongs to, and releases the lock before
   it talks to the core. Command results are applied under the lock again, re-checking the state they
   find: whatever the user did in the meantime wins.
2. **Slots are tracked by download id, not by counting.** Release is idempotent, so two signals for the
   same end (an error event racing a cancel) free one slot, not two, and the active count cannot drift
   below the truth and admit more downloads than allowed. Order in the line: higher `priority` (1..10)
   first, then first come first served.
3. **Status changes are guarded transitions.** `PENDING` to `RUNNING` only from `PENDING`; `ERROR`
   only from `PENDING` / `RUNNING`; and so on. A late event for a download the user already paused or
   cancelled cannot undo that.
4. **Pause, resume and cancel wait for the core's answer** (bounded), so the HTTP response tells the
   truth. A command on a download whose `START` is still in flight waits for that to settle first, so
   commands reach the core in the order the user gave them.
5. **Reply matching is positional.** The core answers commands in the order it read them, on one
   thread per connection, so the client keeps one FIFO of pending commands and each reply completes
   the head. Nothing is keyed by download id, so two commands for the same download in flight at once
   cannot steal each other's answers. The `EVENT` flag is the only thing that tells "the answer to my
   PAUSE 7" from "download 7 just failed", since both are `RSP_ERROR` frames with id 7. A reply that
   does not fit the head of the FIFO means the sides lost step; the client drops the connection and
   resynchronises.
6. **Nothing heavy on the reader thread.** The socket reader only parses frames. Futures and listener
   callbacks run on one dispatcher thread, in the order the core produced them, and progress events are
   coalesced per download while they wait, so a slow database write can delay callbacks but can never
   stall the socket (the core disconnects clients that stop reading).
7. **Commands never throw.** Each returns a future that always completes with an `AckResult`: a
   positive wire code from the core, or a negative `ERR_*` code for problems on this side (not
   connected, connection lost, no reply in time).
8. **Reconcile after every (re)connection.** The daemon asks the core what it is running
   (`STATUS_ALL`) and compares that with the database: downloads that were running when the daemon or
   the core went down are started again and carry on from their checkpoint; downloads the core
   finished or lost in the meantime are corrected. Until that has happened, operations that need the
   core answer `503` rather than guess.

### 3.4 Persistence

SQLite through JPA (`ddl-auto=update`), with the Hikari pool limited to one connection because SQLite
allows a single writer and one pooled connection serialises access instead of failing with
"database is locked". `db/schema.sql` is the reference copy of the schema; the live one is generated
from the entities. Download status values: `0` pending, `1` running, `2` paused, `3` done, `4` error.
Per-segment progress is deliberately not persisted: the core tracks it, and aggregate progress is all
the protocol reports today. The categories are a table of their own; a download is not stored with one, because
its file name decides (4.6).

### 3.5 Core supervision

`IPCBridgeService` adopts a core that is already serving the socket (the daemon restarted while the
core kept running) and otherwise spawns one with `--sock`, so the two can never disagree about the
path. A supervisor thread checks the connection every second; if the core died it restarts the core
(when it is ours) with a back-off from 500 ms to 15 s, and a connection that stays up for 10 s forgives
the last crash. On shutdown only a core the daemon spawned is stopped (`SHUTDOWN`, then `SIGTERM`,
then `SIGKILL` as a last resort); an adopted core is left running. The socket file is never deleted
by the daemon: the core refuses a socket that a live process serves and replaces a stale one itself.

## 4. The desktop UI

The UI (`ui/`) is a React 18 single-page app in an Electron shell. It keeps no download logic of its own: the
daemon is the source of truth, the UI shows what the daemon reports and sends it commands, and what a command
did comes back as an event or as an error the UI puts in words.

```mermaid
flowchart LR
    subgraph Shell["Electron main process"]
        APP["app://-/ <br/> serves ui/build, with the CSP"]
        TOK["apiToken()<br/>reads ~/.fluxdm/api-token"]
        DLG["pickFolder()<br/>the system's folder dialog"]
    end
    subgraph Page["Page (sandboxed renderer)"]
        UI["React UI"]
    end
    D["Daemon<br/>127.0.0.1:7171"]
    APP -- "index.html, script, styles" --> UI
    UI -- "IPC" --> TOK
    UI -- "IPC" --> DLG
    UI -- "REST + STOMP over SockJS<br/>Origin: app://-, Bearer token" --> D
```

### 4.1 Layers

| Folder | Holds |
|---|---|
| `src/api/` | One module per daemon resource (`downloads`, `scheduler`, `categories`, `stats` for health, `live` for the STOMP feed), and `shell`, which wraps the preload's folder dialog and answers "" where there is none (a browser). `client.js` adds the token (read once, and again after a `401`); `errors.js` turns every failure into an `ApiError` with a `kind` and a message that is fit to show. |
| `src/model/` | Pure functions, tested without React: the daemon's JSON and statuses (0 to 4) to the states the UI shows, validation of a destination, a URL, a schedule and a category, what a time written for a time zone comes to (`zones.js`: which moment, or none, or two), which category a file name is in, formatting, the decision tree behind the connection banner and the sidebar indicator, and the choices of look and what each comes to. |
| `src/store/` | Redux Toolkit slices (downloads, settings, bandwidth, connection, categories), `liveSync.js`, and `themeSync.js`, which keeps the page's look in step with the setting. |
| `src/hooks/` | `useLiveSync`, `useBandwidthSync`, `useCategorySync`, `useSettings`, `useSpeedHistory`. |
| `src/components/` | The three views (Downloads, Scheduler, Settings), the sidebar and the dialogs, and `Shared/`: the modal both dialogs stand on, the error boundary, the toggle group and the table of tones. |
| `src/styles/` | `tokens.css`, which names every colour once for each look, and `global.css` (the focus ring, the placeholder colour, reduced motion). |
| `public/` | `index.html`, and `theme-init.js`, which puts the saved look on the page before it is drawn (4.5). |
| `electron/` | The desktop shell (4.4). |

### 4.2 Staying in step with the daemon

`store/liveSync.js` joins a snapshot (`GET /api/downloads`) with the push feed (`/topic/downloads`, `/topic/core`)
without a gap and without going back in time: the feed connects and subscribes first, the snapshot is fetched
while arriving events wait in a buffer, the snapshot goes into the store, and then the buffered events are
applied in order. Every event is absolute (a state, a byte count, never "plus n"), so an event the snapshot
already includes does no harm. A snapshot is taken again after every reconnect, when the daemon reports that its
core is back, once a minute as a safety net, and soon after an event for a download the UI does not have (another
client added it; the event carries no URL or path). A failed snapshot is retried with a growing delay. What is
wrong is reported through the connection slice, never thrown, and `model/connection.js` turns it into one
message for both the banner and the indicator.

### 4.3 Views

Downloads stays mounted while another view is shown (hidden, not unmounted), so its tab and the live speed graph
are not lost; Scheduler and Settings mount when shown and read the daemon afresh. Every failure is shown, not
swallowed. The bandwidth setting is the daemon's (`GET` / `PUT /api/bandwidth`), shown in KB/s and sent in
bytes/s.

### 4.4 The Electron shell

`electron/main.js` hands Electron to `shell.js`, which holds the logic and takes Electron as an argument, so that
it is tested against a stand-in (`npm run test:electron`). The page is treated as untrusted web content:

- **It is served, not opened.** The main process registers `app://` as a standard, secure scheme and answers
  `app://-/…` from `ui/build` (`appProtocol.js`: GET and HEAD only, and no address that leaves the build
  directory however it is spelled). A page opened from a file sends `Origin: null`, which the daemon refuses;
  this one sends `Origin: app://-`, which is on the daemon's allow-list.
- **It runs under a Content-Security-Policy** (`security.js`) built from the daemon's address: scripts, styles,
  images and fonts from the app only, connections to `http://127.0.0.1:7171` and `ws://127.0.0.1:7171` only, no
  frames, forms, plug-ins or `<base>`, no inline code, no `eval`. The daemon's address is written in
  `src/api/config.js` and in `electron/config.js`; a test fails if they differ, and another compares both with the
  daemon's `application.properties`.
- **The window is confined.** Sandboxed, no Node integration, context isolation and web security on, no
  webviews. It cannot navigate or redirect away from the app, cannot open windows, and is granted no permission.
  Only one instance runs, and a missing build is a message that says what to run.
- **The preload exposes two functions.** `window.fluxdm.apiToken()` asks the main process for the contents of the
  token file. `window.fluxdm.pickFolder(start)` asks it to show the system's folder dialog and answers the path the
  user chose, or "" if they gave up. The main process answers only the app's own top-level page (not a frame in it,
  not another address), and opens one folder dialog at a time. The page says only where the dialog should open: a
  folder written the way the daemon reads it, or nothing; `folders.js` opens it in the nearest folder above that
  exists, and at home for anything else. The page is not told whether a folder exists, and learns nothing about the
  disk but what the user chooses.
- **It has no developer tools.** `devTools` is off in the window's preferences unless this is a development run
  (`npm run electron:dev`), so no menu entry, shortcut or call opens them, and they are closed again if they open
  anyway. The packaged app sets a menu of its own (`menu.js`: quit, edit, zoom, full screen and window roles; the
  `viewMenu` role is not used, because it brings Reload and Toggle Developer Tools). Started with `--inspect*` or
  `--remote-debugging-*` (or the one-dash spelling Chromium also reads), it says so and quits before it sets anything
  up. A packaged app ignores `NODE_ENV=development`: `main.js` tells `launch.js` whether the app is packaged. Node's
  own inspector and `NODE_OPTIONS` are closed by Electron's fuses, which the packaging has to set
  ([AUDIT.md](AUDIT.md), H4). To debug the UI, use an ordinary browser against the development server.

### 4.5 Looks, focus and a broken view

**Looks.** The setting is Dark, Light or Match system (`model/theme.js`). Dark is the default, and a kept value that
is no choice is dark. `store/themeSync.js` puts the look the setting comes to on `<html>` as `data-theme`, follows the
setting, and, for Match system, follows the computer's `prefers-color-scheme` while the window is open.
`public/theme-init.js` does the same once, from the saved setting, in the head of the page, so that the first frame
is already in the right look instead of dark until the interface has run. It is a file of its own, because the
page's policy allows no inline script, and a test runs it against the app's own decision for every kind of kept
value.

Every colour is a name in `styles/tokens.css`, with a value for each look (`:root` is dark, `:root[data-theme="light"]`
is light) and a `color-scheme` for each, so that the browser's own parts (the date picker, the scrollbars) follow.
`components/Shared/tones.js` makes six tones of them (a text colour, a tint and an edge) for the badges and buttons.
The tests read the stylesheet and every source file (`styles/colours.test.js`): a colour typed anywhere but
`tokens.css`, a name that one look lacks, that nothing uses or that is not defined, and a `color-scheme` set anywhere
else all fail, and so does any pair that is drawn (text on its surface, a tone on its tint, the edge of a field, the
focus ring, a bar on its track) under WCAG 2.1 AA in either look.

**Focus and motion.** `:focus-visible` draws a ring in the `--focus` colour. Both dialogs stand on `Shared/Modal`: it
is drawn at the end of `<body>`, everything else in `<body>` is made inert and hidden from screen readers while it is
open (counted, so a dialog over a dialog keeps the page shut until the last is gone), the focus goes in, wraps and
returns to what had it, and Escape is answered in one place. The overlay scrolls, and the box centres itself with auto
margins, so a dialog that does not fit the window starts at its top and can be scrolled to its end. Animations and
transitions end for whoever has asked the system for reduced motion.

**A broken view.** Each view has an error boundary, and one surrounds the app (`Root.jsx`). A component that throws
while rendering is replaced by an alert that names the view and shows the message, with Try again and Reload window;
the sidebar and the other views stay usable, and the packaged app has no developer tools to show why. Errors outside
rendering (event handlers, promises nobody awaits) are not caught by React, and not by this.

**A lost daemon.** While the live feed is down, or the daemon says its core is, the list is stale (`isStale` in
`model/connection.js`): running and queued rows say "no live data" in place of a speed, are drawn dashed and muted
and show no time left, and the speed in the sidebar and in the graph reads zero. Everything returns with the link;
the downloads in the store are never touched.

### 4.6 Categories

The daemon keeps the list (`GET /api/categories`) and the rules for what a category may hold.
`hooks/useCategorySync.js` reads the list when the link to the daemon goes live, and the Categories tab reads it again
each time it is opened, so a restart of the daemon, or a change made by another client, is picked up then and not
before. A download is not stored with a category: `model/categories.js` decides from its file name, so changing the
categories also files the downloads there already are, and nothing is migrated. The longest extension that ends the
name wins (`a.tar.gz` is `.tar.gz`'s, not `.gz`'s), the case of the letters and the way an accent was typed do not
matter, a name that is only an extension (`.mp4`) is a hidden file and has none, and a file that fits no extension
goes to the category that has none, if there is one.

The sidebar lists the categories with a count each and narrows the downloads to the one chosen; the choice cannot
outlive its category. Settings has a Categories tab to add, change and delete them. Its checks are the daemon's,
written again in `model/categoryEdit.js` so that a mistake is shown beside the field: they may be looser than the
daemon's and must not be stricter, and what the daemon answers (a 400 or a 409) is shown as it is. A save or a delete
that the daemon refuses reads the list again, so the screen shows what the daemon has. The new-download dialog offers
the folder of the category the file name is in, and says whose it is, until the user types a folder of their own; a
category with no folder offers the default folder from Settings.

## 5. Failure handling

| Event | What happens |
|---|---|
| Core crashes or is `kill -9`'d | The supervisor notices within a second and restarts it with back-off. After reconnecting, the daemon reconciles: interrupted downloads restart and continue from their last checkpoint (or come back paused with `fluxdm.recovery.auto-resume=false`). |
| Daemon restarts | A running core is adopted and downloads continue without interruption. |
| Power loss mid-download | Up to 3 s of per-segment progress is repeated on the next run; the file is not corrupted, because all writes are positional into a pre-allocated file. |
| Remote file changes while paused | The validator no longer matches: the download starts over and the log says why. |
| Disk too small | The download is refused at the start with a disk-space error, before any bytes are fetched, saying how big the file is and how much is free. The free space is compared first and `fallocate` is the second check (a quota, another writer); either way the file and whatever `fallocate` took are removed. A file system without `fallocate` has only the first check, so several large downloads at once can still fill it; the writes then fail with a disk-space error and each download keeps what it has written. |
| More downloads than the limit | A `START` or `RESUME` past the limit (256 running at once by default, `--max-downloads`) is refused with a message that names it, and nothing else changes: the registry, the paused download whose id was named, the files. A paused, finished or failed download holds no worker and does not count. The daemon's own queue (`fluxdm.max-concurrent-downloads`, 4 by default) keeps well inside the limit, which is there for a client that does not. |
| Server answers `429` / `503` | Handled by the host gate: connections are cut to what the server tolerates, `Retry-After` is honoured, and the download waits within its patience ([RATE_LIMITING.md](RATE_LIMITING.md)). |
| Server ignores `Range` | One segment adopts the probe's connection and streams the whole body. |
| A kept connection the server had closed | Found out when it is taken (the peer's hang-up is visible) or, when the server was a moment faster, when the request cannot be sent or the connection closes before the first byte of the answer. The request is made again at once on a new connection; no retry is spent, and the log says so at debug level. |
| A client stops reading events | Progress frames are dropped above 256 KiB queued; the client is disconnected above 8 MiB. Other clients and all downloads are unaffected. |
| Malformed IPC frame (bad magic, bad version, oversized payload) | The client is disconnected; the stream cannot be resynchronised. The core keeps running. |
| 17th client connects | Refused (`FLUX_IPC_MAX_CLIENTS` = 16). |
| Checksum mismatch | The download ends in `ERROR` with the checksum wire code. The file is deleted, because a file that failed verification must not sit at its final name looking finished, and its resume state is discarded. |

## 6. Design decisions

**Two processes instead of JNI.** A crash, leak or stall in the transfer engine must not take down the
API, and the reverse. A socket boundary makes each side independently restartable, and the daemon
proves it can recover: the supervisor, the adoption logic and the reconcile step exist because the
boundary is real.

**One thread and one `epoll` loop per download.** Parallelism across downloads comes from threads;
parallelism inside a download comes from non-blocking sockets. That keeps segment code free of locks
(the hardest class of bug to test for), makes cancellation a matter of one flag and one `eventfd`,
and bounds a download's footprint (a 512 KiB worker stack plus one 256 KiB write buffer per
segment).

**Ranged `GET` as the probe.** It answers the three questions that matter (size, range support,
validators) in one round trip, works against servers that mishandle `HEAD`, and, when ranges turn out
to be unsupported, its connection is simply the download.

**Byte accounting by `received`, not `written`.** Re-requesting from `range_start + received` means a
failure never re-downloads or double-counts buffered bytes. The behaviour suite checks the SHA-256 of
every file it downloads, including across resets, retries and resumes, and that progress never goes
backwards or past the total.

**Charge-after-read rate limiting.** Refusing a charge for bytes already in the buffer would lose track
of data that really crossed the network. Debt-based accounting is exact on average and needs no timers
on the fast path.

**A shared, learning host gate instead of per-download politeness.** Rate limits are a property of the
*server*, not of one download. Two downloads from the same host must share what the host tolerates, so
the policy is process-wide ([RATE_LIMITING.md](RATE_LIMITING.md)).

**A versioned, fixed-layout binary protocol.** 16-byte header, little-endian, packed structs whose
sizes are pinned by `_Static_assert` in the core, so an accidental layout change breaks the build
instead of production. The Java codec mirrors the layout and is exercised against both a scripted
fake core and the real binary.

**Positional acknowledgement instead of request ids.** The core handles commands on one thread in
arrival order, so replies are ordered per connection and no id bookkeeping is needed. The `EVENT` flag
removes the one ambiguity that remains.

## 7. Security model

- **The API listens on `127.0.0.1` only, and every request proves where it comes from.** It starts
  downloads that write anywhere the daemon's user can write, so `security/ApiGuardFilter` runs in front
  of Spring MVC and `security/ApiGuard` decides, in this order: `Host` must be one of
  `fluxdm.api.allowed-hosts` (a page that DNS rebinding has pointed at `127.0.0.1` still names its own
  host, so this stops rebinding); `Origin`, when present, must be one of `fluxdm.api.allowed-origins`
  (exact strings; `null` and wildcards are refused), which stops cross-site requests and WebSocket
  hijacking; and the request must carry `Authorization: Bearer <token>`. The token is 256 random bits in
  `~/.fluxdm/api-token` (mode `0600`, created atomically on first start, kept across restarts, compared
  in constant time); the daemon refuses to start if it cannot prepare the file. A CORS preflight and the
  `/ws` handshake carry no token, because browsers cannot add headers there, so only their `Host` and
  `Origin` are checked (the `/ws` exemption matches the URI exactly as sent, in plain form only, so
  `/ws/../api/downloads` is not exempt; for the same reason nothing but the SockJS endpoint may ever be
  served under `/ws`); on the WebSocket, `security/StompAuthInterceptor` requires the token in the
  `CONNECT` frame and refuses every other frame until a `CONNECT` has succeeded. Refusals are fixed
  texts that never echo client input and are logged at most once every 30 seconds per kind. The token
  protects against web pages and other accounts, not against other programs running as the same user
  ([SECURITY.md](../SECURITY.md#known-limitations)).
- **The IPC socket is mode `0600` and lives in a directory only its user can enter**:
  `$XDG_RUNTIME_DIR/fluxdm/` when that is a private directory of the user's, otherwise
  `~/.fluxdm/run/`. Both the core (`core/src/ipc/sock_path.c`) and the daemon (`security/RuntimeDir`)
  create the directory mode `0700`, close one that was left open, and refuse a symbolic link, a file
  or another user's directory, so nobody else can plant a socket there for the daemon to adopt. The
  core will not take over a socket that a live process serves, and it never deletes a path that is not
  a socket. `~/.fluxdm` itself, which also holds the database and the token, is mode `0700` too
  (`security/DataDir`).
- **The desktop app treats its page as untrusted web content** ([section 4.4](#44-the-electron-shell)): it is served
  by the main process as `app://-/` under a Content-Security-Policy that limits it to its own code and the
  daemon, runs sandboxed without Node, cannot navigate away, open windows or obtain permissions, and can ask the
  main process for the API token only as the app's own top-level page.
- **TLS verification cannot be disabled.** Peer certificate and hostname (or IP) checks are always on.
- **Untrusted input is validated at every boundary**: URL, path and payload lengths and embedded NULs
  in `CMD_START`; frame magic, version and size; the `.fluxpart` file's structure before any of it is
  used; chunked-encoding and header sizes in the HTTP parser.
- **Secrets stay out of logs**: credentials in URL userinfo and signed query strings are stripped.

Report vulnerabilities as described in [SECURITY.md](../SECURITY.md).
