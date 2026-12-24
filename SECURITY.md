# Security policy

FluxDM downloads files from the network and writes them to disk on behalf of a local API, so security
matters here. This page says how to report a problem, what is protected today, and, just as
important, what is not.

## Supported versions

FluxDM is pre-1.0. Only the latest release and the `main` branch receive security fixes.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose
**Report a vulnerability**
([direct link](https://github.com/PhillipWanjiru/Fluxdm/security/advisories/new)).

Please include:

- the affected component (core, daemon, protocol, ...) and the version or commit;
- what an attacker needs to be able to do (reach the API, control a server you download from, run code
  as another local user, ...);
- steps to reproduce, or a proof of concept;
- the impact as you understand it.

What to expect: an acknowledgement within a week, an assessment, a fix developed privately where the
issue is real, and credit in the advisory and the changelog if you want it. Please allow a reasonable
time to fix the problem before you disclose it.

## Scope

**In scope**

- Memory-safety and logic errors in the C core that a remote server or a local client can trigger:
  parsing of HTTP responses, redirects, chunked encoding, the IPC frame decoder, the `.fluxpart`
  resume file, path handling, TLS verification.
- Request validation and path handling in the daemon's REST and STOMP interface.
- Anything that lets a web page, another local user or another process do something to a user's
  downloads that they did not intend.
- What the desktop app's page may load, reach and ask of its Electron shell (`ui/electron/`).

**Out of scope**

- The browser extension, which is a prototype ([ROADMAP](docs/ROADMAP.md)).
- Exposing the daemon beyond `127.0.0.1`, which is unsupported (see below).
- Denial of service by someone who is already allowed to use the API.
- Attacks that need root or the same user account on the machine.

## What is protected today

- **TLS verification cannot be switched off.** The core verifies the peer certificate against the
  system trust store and checks the host name, or the IP address for literal addresses. TLS 1.2 is the
  minimum. A failed verification ends the connection before any request is sent.
- **The core's IPC socket is mode `0600` and sits in a directory only you can enter**:
  `$XDG_RUNTIME_DIR/fluxdm/` when that is a private directory of yours, otherwise `~/.fluxdm/run/`,
  created mode `0700`. A symbolic link, a file or another user's directory in its place is refused, so
  nobody else can plant a socket for the daemon to adopt. The core refuses to take over a socket that a
  live process serves and never deletes a path that is not a socket.
- **Network and IPC input is validated.** Header sizes, chunk sizes, `Content-Range` against the range
  that was requested, frame magic, version and length, URL and path lengths, embedded NUL bytes, and
  the structure of a `.fluxpart` file before any of it is used. The decoders are tested with garbage,
  truncated and oversized input under AddressSanitizer and UndefinedBehaviorSanitizer.
- **The core is built hardened, and the build is checked.** A position-independent executable with full RELRO,
  a non-executable stack, the stack protector and stack-clash protection, fortified libc calls and, on x86-64,
  control-flow protection (IBT and shadow stack). The flags are written in `core/Makefile` and not left to
  the compiler's defaults, and `tests/check_binary.sh` reads each property back from the built file, in CI too.
- **The core gives up what a downloader never needs.** Before it reads anything from outside, the core sets
  `no_new_privs` and installs a seccomp filter that refuses, with `EPERM`, the system calls it has no use for:
  `execve` and `execveat`; `ptrace` and the other ways into a process; namespaces (`unshare`, `setns`, `clone`
  with a `CLONE_NEW*` flag) and mounts; kernel modules, `kexec`, `reboot`; `bpf`, `perf_event_open`,
  `userfaultfd`, `io_uring` and keyrings; the clock and the host name; the `ioctl` calls that type into the
  terminal the core was started from; and sockets of any family but `AF_UNIX`, `AF_INET`, `AF_INET6` and
  `AF_NETLINK`. A call made through another architecture's system call table ends the process. So a flaw in a
  parser could not be turned into a shell by the usual routes. It is a deny-list on purpose: an allow-list is
  stronger on paper, and breaks on the first libc, name-service module or kernel that makes a call nobody listed,
  which for a daemon on a desktop means a download manager that stops working after an update. The filter does
  not limit the files the core can touch or the network it can reach: those are the job of the folder it
  writes to and of the host gate. `--no-seccomp` or `FLUXDM_NO_SECCOMP=1` turns the filter off (for a debugger,
  say); `no_new_privs` stays on either way, and a kernel that has no seccomp leaves the core running with a
  line in its log. `tests/test_unit_sandbox.c` states every refused call on its own, apart from the source;
  `tests/mutation_sandbox.py` breaks the filter 16 ways to show that the suite notices; and the behaviour suite
  makes three of the calls from inside a download worker of the shipped binary, with and without the filter.
- **The core limits what a client can make it hold.** At most 256 downloads run at once (`--max-downloads`, up to
  4096): each one holds a thread and up to 64 sockets and their buffers, and a `START` or `RESUME` past the limit
  is refused with a message that names it, so a client that loops cannot use up the machine's memory or
  descriptors. A file is refused before the disk is asked for the space when it cannot fit (see
  [ARCHITECTURE.md](docs/ARCHITECTURE.md)), and the other bounds are in the table of limits in
  [IPC_PROTOCOL.md](docs/IPC_PROTOCOL.md#limits-and-back-pressure).
- **A kept connection is used only for what it was made for.** Idle connections are matched on host name, port and
  scheme (and, inside one download, on the peer address that answered its probe): an https connection, verified
  against its host name when it was made, is never used for another name, and one made for `localhost` is never
  used for `127.0.0.1`. Credentials are not part of a connection: every request carries its own `Authorization`
  header, to the host named in its URL and to no other. A connection is looked at before it is used, and one whose
  server has hung up or sent something nobody asked for is closed; a response that is not exactly as long as its
  headers said, or a server that says it is closing, keeps the connection out of the pool; the ones kept for a
  server that answers `429` or `503` are closed at once; and every one of them is closed when the core stops.
  A response that arrives on a reused connection is checked like any other (status, byte range, size). They are
  kept for 10 seconds by default; `--idle-timeout 0` turns reuse off.
- **A resume is refused when the remote file changed** (validator and size mismatch), so a partial
  file is never spliced with a different version of the file.
- **The resume file is private and holds no password.** `<download>.fluxpart` is created mode `0600`, is
  never opened through a link (a link planted at its temporary name in a shared folder does not make the
  core overwrite the file it points to), is refused when it is a FIFO or a folder, and keeps the URL
  without its `user:password@` part.
- **Passwords in URLs stay out of the core's messages.** The core's log never had them, and its error
  replies, which the daemon logs and the UI shows, name a refused URL without its `user:password@` part.
  (The daemon's database does keep the URL as it was given, in the `~/.fluxdm` folder only you can enter.)
- **A file that fails checksum verification is deleted**, not left at its final name.
- **Credentials go only where they were meant to.** Basic-authentication credentials in a URL are
  sent to that URL's origin and are not carried over a redirect to another host, another port or a
  downgraded scheme.
- **Secrets stay out of logs.** URL credentials and query strings (where signed URLs keep their
  secrets) are stripped from log lines.
- **The API listens on `127.0.0.1` only** (`server.address`), **and checks every request**, in this order:
  1. `Host` must be `127.0.0.1`, `localhost` or `[::1]` (`fluxdm.api.allowed-hosts`; the port does not
     matter). A web page whose own host name has been pointed at `127.0.0.1` ("DNS rebinding") still sends
     its own name, so it is refused.
  2. `Origin`, when the request has one, must be on the allow-list (`fluxdm.api.allowed-origins`: the
     React dev server and the Electron app). Entries are exact strings; wildcards are not accepted, and the
     origin `null` (sandboxed frames, `data:` pages, `file://`) is refused. This covers cross-site requests,
     CORS preflights and the WebSocket handshake.
  3. The request must carry `Authorization: Bearer <token>`: 256 random bits kept in
     `~/.fluxdm/api-token` (mode `0600`), created on the first start, kept across restarts and compared in
     constant time. The STOMP endpoint takes the token in the `CONNECT` frame, because a browser cannot add
     a header to a WebSocket handshake, and refuses every other frame until a `CONNECT` has succeeded. If
     the daemon cannot prepare the token file safely, it does not start.

  A refusal is a fixed `401` or `403` text that never repeats what the client sent, and is logged at most
  once every 30 seconds per kind, with control characters removed from what the client sent.
- **The daemon's data directory `~/.fluxdm` is mode `0700`.** The download database in it lists every URL
  and destination path. A directory that an earlier version left open is closed at start.
- **The desktop app treats its own page as untrusted web content.** The Electron main process serves the packaged
  page as `app://-/` (a page opened from a file sends `Origin: null`, which the daemon refuses) under a
  Content-Security-Policy that allows scripts, styles, images and fonts only from the app, connections only to the
  daemon (`http://127.0.0.1:7171` and `ws://127.0.0.1:7171`), and no frames, forms, plug-ins, `<base>`, inline code
  or `eval`. The window is sandboxed, has no Node integration and no webviews, cannot navigate or redirect away
  from the app, cannot open windows and is granted no permission. The page has two powers over your computer:
  `window.fluxdm.apiToken()`, which reads the token file, and `window.fluxdm.pickFolder(start)`, which shows the
  system's folder dialog and answers the path the user chose in it, or nothing. The dialog is the system's own, which
  the page can neither draw nor click; the page says only where it should open (a folder written as the daemon reads
  it, which the shell checks, or nothing), is not told whether that folder exists, and learns nothing else about the
  disk. Both answer only the app's own top-level page, and one folder dialog is open at a time. The packaged
  app has no developer tools (no menu entry, shortcut or call opens them) and quits when it is started with a
  debugging switch (`--inspect*`, `--remote-debugging-*`); Node's own inspector and `NODE_OPTIONS` are closed by
  Electron's fuses, which the packaging has to set. The rules are in `ui/electron/security.js` and `ui/electron/shell.js`
  and are tested (`npm run test:electron`).

## Known limitations

These are real, they are tracked on the [roadmap](docs/ROADMAP.md), and they are the reason the API
must stay on loopback.

1. **The token keeps out web pages, other accounts, and programs that cannot read your home directory.
   It does not keep out other programs running as you.** Anything that runs as your user can read
   `~/.fluxdm/api-token`, as it can read your SSH keys, and can write files wherever you can without
   asking the daemon. There is one token for all clients and it does not expire. To rotate it, stop the
   daemon, delete the file and start the daemon again; clients read the new one.
2. **A socket path you set yourself is used as given.** `fluxdm.core.socket-path` and `fluxdm-core --sock`
   skip the private-directory rules above. Keep such a socket in a directory only you can enter.
3. **The daemon writes wherever its user can write.** That is the job of a download manager, and it is
   why the token matters. There is no sandbox and no allow-list of destination directories.
4. **A file that changes in place without changing size during a single uninterrupted run is not
   detected** (only a resume checks the validators).
5. **Redirects may cross hosts and schemes**, including from `https` to `http`, as in most download
   tools. They are followed without credentials (see above), but the content that arrives is whatever
   the final server sends: verify checksums for anything important.
6. **The desktop app runs on Electron 29, which upstream no longer supports**, so the Chromium inside it
   receives no security fixes. The page loads nothing from the network and is confined as described above,
   which limits what a flaw could reach, but moving to a supported release is on the audit list
   ([ROADMAP](docs/ROADMAP.md#before-10-the-audit)). The packaged app has no developer tools, so nothing in
   it can be inspected from the window; a policy violation is seen in a development run (`npm run electron:dev`).

## Hardening checklist for users

- Keep `server.address=127.0.0.1`. Do not publish the port, forward it, or put it behind a proxy, and do
  not add other names to `fluxdm.api.allowed-hosts`: exposing the API beyond loopback is unsupported.
- Leave `fluxdm.api.auth.enabled` on (`false` is a development switch) and keep the token private: do not
  commit it, paste it into a script you share, or put it in a URL. If it leaks, rotate it (limitation 1).
- Do not run the daemon or the core as root.
- If you set `fluxdm.core.socket-path`, keep the socket in a directory only you can enter (limitation 2).
- Verify checksums for anything important (`checksumType` / `checksum` in the API).
- Keep the desktop app's sandbox on. If Electron asks for its `chrome-sandbox` helper to be set up, do that
  ([README](README.md#run-the-desktop-ui)) instead of starting it with `--no-sandbox`.
