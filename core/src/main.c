/* FluxDM — core/src/main.c
 * Entry point of the C core daemon process.
 * The Java daemon starts this process on boot and talks to it over a Unix
 * socket (mode 0600, by default inside a private directory: see ipc/sock_path.h).
 *
 * Usage:
 *   fluxdm-core [--sock <path>] [--limit <bytes_per_sec>] [--log <0|1|2>]
 *               [--patience <seconds>] [--max-downloads <n>] [--idle-timeout <seconds>]
 *               [--no-seccomp]
 */

#include "../include/connection.h"
#include "../include/downloader.h"
#include "../include/errors.h"
#include "../include/hostgate.h"
#include "../include/version.h"
#include "ipc/sock_path.h"
#include "ipc/socket_server.h"
#include "sandbox.h"
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>

static flux_registry_t   g_registry;
static flux_ipc_server_t g_ipc_server;

/* ── Signals ──────────────────────────────────────────────────────────────── */

/* Only async-signal-safe work: flux_ipc_stop() stores a flag and write()s an eventfd. */
static void handle_signal(int sig) {
    (void)sig;
    flux_ipc_stop(&g_ipc_server);
}

/* Give up what a downloader never needs (sandbox.h). Nothing here is fatal: a kernel without seccomp, or one that
 * says no, leaves the core working, with a line in the log saying what is missing. Runs before the first thread is
 * created, because the filter covers only the threads that come after it. */
static void enter_sandbox(int want_seccomp) {
    if (flux_sandbox_no_new_privs() < 0)
        flux_log(1, "sandbox: cannot set no_new_privs: %s", strerror(errno));

    if (!want_seccomp) {
        flux_log(1, "sandbox: system call filter off (--no-seccomp or FLUXDM_NO_SECCOMP)");
        return;
    }
    int n = flux_sandbox_seccomp(EPERM);
    if (n > 0)       flux_log(1, "sandbox: no new privileges; %d system calls refused", n);
    else if (n == 0) flux_log(1, "sandbox: no system call filter for this architecture");
    else             flux_log(1, "sandbox: cannot install the system call filter: %s", strerror(errno));
}

/* Every segment needs a socket: lift the soft open-file limit to the hard one. */
static void raise_fd_limit(void) {
    struct rlimit rl;
    if (getrlimit(RLIMIT_NOFILE, &rl) != 0) return;
    rlim_t want = rl.rlim_max;
    if (want == RLIM_INFINITY || want > 1048576) want = 1048576;
    if (rl.rlim_cur >= want) return;
    rl.rlim_cur = want;
    if (setrlimit(RLIMIT_NOFILE, &rl) != 0) {          /* e.g. above fs.nr_open */
        rl.rlim_cur = 65536 < rl.rlim_max ? 65536 : rl.rlim_max;
        setrlimit(RLIMIT_NOFILE, &rl);
    }
}

/* ── Arguments ────────────────────────────────────────────────────────────── */

typedef struct {
    uint64_t    global_limit;    /* bytes/sec, 0 = unlimited */
    int         log_level;       /* 0 quiet, 1 info, 2 debug */
    const char *sock_path;       /* NULL = default           */
    int         patience_set;    /* --patience was given     */
    uint32_t    patience_ms;
    int         max_downloads;   /* 0 = the default (FLUX_ACTIVE_DEFAULT) */
    int         idle_set;        /* --idle-timeout was given */
    uint32_t    idle_ms;
    int         seccomp;         /* install the system call filter (default) */
} flux_args_t;

static void usage(FILE *out) {
    fprintf(out,
        "FluxDM core daemon %s\n"
        "Usage: fluxdm-core [options]\n"
        "  --sock  <path>        Unix socket to listen on (default $XDG_RUNTIME_DIR/fluxdm/core.sock,\n"
        "                        else ~/.fluxdm/run/core.sock; the directory is created private)\n"
        "  --limit <bytes/sec>   Global bandwidth cap, 0 = unlimited (default 0)\n"
        "  --log   <0|1|2>       Log level: 0 quiet, 1 info, 2 debug (default 1)\n"
        "  --patience <seconds>  How long a download keeps waiting for a server that answers\n"
        "                        429 / 503 while it serves none of our connections before\n"
        "                        it fails, 0 = fail at the first refusal (default 300)\n"
        "  --max-downloads <n>   Most downloads that may be starting or running at once, 1 to %d\n"
        "                        (default %d); a START or RESUME past it is refused\n"
        "  --idle-timeout <seconds>\n"
        "                        How long a connection is kept for the next request to the same\n"
        "                        server, 0 to %d; 0 = never reuse one (default %d). A server's own\n"
        "                        Keep-Alive timeout, when shorter, wins\n"
        "  --no-seccomp          Do not install the system call filter that refuses exec, ptrace,\n"
        "                        namespaces, mounts, modules and the like (also FLUXDM_NO_SECCOMP=1).\n"
        "                        no_new_privs stays on either way\n"
        "  --version             Print the version and exit\n"
        "  --help                Show this message\n", FLUXDM_VERSION, FLUX_ACTIVE_CEILING, FLUX_ACTIVE_DEFAULT,
        FLUX_CONN_IDLE_CEILING_S, FLUX_CONN_IDLE_DEFAULT_S);
}

/* A plain decimal number: no sign, no blanks, no trailing junk, no empty string
 * (strtoull alone accepts "" as 0 and "-1" as 2^64-1). */
static int parse_uint(const char *s, unsigned long long *out) {
    if (*s < '0' || *s > '9') return -1;
    char *end = NULL;
    errno = 0;
    unsigned long long v = strtoull(s, &end, 10);
    if (errno != 0 || !end || *end != '\0') return -1;
    *out = v;
    return 0;
}

static int parse_args(int argc, char **argv, flux_args_t *args) {
    memset(args, 0, sizeof(*args));
    args->log_level = 1;
    args->seccomp   = 1;
    const char *no_seccomp = getenv("FLUXDM_NO_SECCOMP");      /* anything but empty or 0 */
    if (no_seccomp && *no_seccomp && strcmp(no_seccomp, "0") != 0) args->seccomp = 0;

    for (int i = 1; i < argc; i++) {
        const char *a = argv[i];
        int has_value = i + 1 < argc;

        if (strcmp(a, "--limit") == 0 && has_value) {
            unsigned long long v;
            if (parse_uint(argv[++i], &v) < 0) { fprintf(stderr, "fluxdm-core: bad --limit value\n"); return -1; }
            args->global_limit = (uint64_t)v;
        } else if (strcmp(a, "--log") == 0 && has_value) {
            args->log_level = atoi(argv[++i]);
            if (args->log_level < 0) args->log_level = 0;
            if (args->log_level > 2) args->log_level = 2;
        } else if (strcmp(a, "--patience") == 0 && has_value) {
            unsigned long long v;
            if (parse_uint(argv[++i], &v) < 0 || v > 86400ull) {
                fprintf(stderr, "fluxdm-core: bad --patience value (seconds, 0 to 86400)\n");
                return -1;
            }
            args->patience_set = 1;
            args->patience_ms  = (uint32_t)(v * 1000u);
        } else if (strcmp(a, "--max-downloads") == 0 && has_value) {
            unsigned long long v;
            if (parse_uint(argv[++i], &v) < 0 || v < 1 || v > FLUX_ACTIVE_CEILING) {
                fprintf(stderr, "fluxdm-core: bad --max-downloads value (1 to %d)\n", FLUX_ACTIVE_CEILING);
                return -1;
            }
            args->max_downloads = (int)v;
        } else if (strcmp(a, "--idle-timeout") == 0 && has_value) {
            unsigned long long v;
            if (parse_uint(argv[++i], &v) < 0 || v > FLUX_CONN_IDLE_CEILING_S) {
                fprintf(stderr, "fluxdm-core: bad --idle-timeout value (seconds, 0 to %d)\n", FLUX_CONN_IDLE_CEILING_S);
                return -1;
            }
            args->idle_set = 1;
            args->idle_ms  = (uint32_t)(v * 1000u);
        } else if (strcmp(a, "--sock") == 0 && has_value) {
            args->sock_path = argv[++i];
        } else if (strcmp(a, "--no-seccomp") == 0) {
            args->seccomp = 0;
        } else if (strcmp(a, "--version") == 0) {
            printf("fluxdm-core %s\n", FLUXDM_VERSION);
            exit(0);
        } else if (strcmp(a, "--help") == 0 || strcmp(a, "-h") == 0) {
            usage(stdout);
            exit(0);
        } else {
            fprintf(stderr, "fluxdm-core: unknown or incomplete argument: %s\n", a);
            usage(stderr);
            return -1;
        }
    }
    return 0;
}

static void print_banner(const char *sock_path) {
    fprintf(stderr,
        "\n"
        "  ███████╗██╗     ██╗   ██╗██╗  ██╗██████╗ ███╗   ███╗\n"
        "  ██╔════╝██║     ██║   ██║╚██╗██╔╝██╔══██╗████╗ ████║\n"
        "  █████╗  ██║     ██║   ██║ ╚███╔╝ ██║  ██║██╔████╔██║\n"
        "  ██╔══╝  ██║     ██║   ██║ ██╔██╗ ██║  ██║██║╚██╔╝██║\n"
        "  ██║     ███████╗╚██████╔╝██╔╝ ██╗██████╔╝██║ ╚═╝ ██║\n"
        "  ╚═╝     ╚══════╝ ╚═════╝ ╚═╝  ╚═╝╚═════╝ ╚═╝     ╚═╝\n"
        "\n"
        "  C core daemon %s\n"
        "  IPC socket : %s\n"
        "\n", FLUXDM_VERSION, sock_path);
}

/* ── Main ─────────────────────────────────────────────────────────────────── */

int main(int argc, char **argv) {
    flux_args_t args;
    if (parse_args(argc, argv, &args) < 0) return 2;

    flux_log_set_level(args.log_level);
    char        default_sock[108];                  /* sizeof(sockaddr_un.sun_path) */
    const char *sock_path = args.sock_path;
    if (!sock_path || !*sock_path) {
        if (flux_ipc_default_sock_path(default_sock, sizeof(default_sock)) < 0) {
            fprintf(stderr, "[fluxdm-core] cannot choose a socket: %s\n", flux_last_error_str());
            return 1;
        }
        sock_path = default_sock;
    }
    if (args.log_level > 0) print_banner(sock_path);

    if (args.patience_set) flux_gate_set_patience_ms(args.patience_ms);
    if (args.idle_set && flux_pool_set_idle_ms(args.idle_ms) == 0) {
        if (args.idle_ms) flux_log(1, "idle connections are kept for %u s for the next request", (unsigned)(args.idle_ms / 1000u));
        else              flux_log(1, "connection reuse is off");
    }
    raise_fd_limit();
    signal(SIGPIPE, SIG_IGN);                   /* broken pipes are reported through return codes */
    enter_sandbox(args.seccomp);                /* before the first thread, and before anything from outside is read */

    if (flux_registry_init(&g_registry) < 0) {
        fprintf(stderr, "[fluxdm-core] cannot initialise: %s\n", flux_last_error_str());
        return 1;
    }
    if (args.global_limit > 0) {
        flux_bw_set_rate(&g_registry.global_bw, args.global_limit);
        flux_log(1, "global limit: %llu bytes/sec", (unsigned long long)args.global_limit);
    }
    if (args.max_downloads > 0 && flux_registry_set_max_active(&g_registry, args.max_downloads) == 0)
        flux_log(1, "download limit: %d running at once", args.max_downloads);

    if (flux_ipc_server_init(&g_ipc_server, &g_registry, sock_path) < 0) {
        fprintf(stderr, "[fluxdm-core] cannot start the IPC server: %s\n", flux_last_error_str());
        flux_ipc_server_close(&g_ipc_server);
        flux_registry_destroy(&g_registry);
        return 1;
    }

    /* Handlers go in only now: flux_ipc_stop() needs the server's wake-up fd. */
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = handle_signal;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT,  &sa, NULL);
    sigaction(SIGHUP,  &sa, NULL);

    int rc = flux_ipc_server_run(&g_ipc_server);

    flux_log(1, "shutting down...");
    flux_registry_destroy(&g_registry);         /* stops every download, keeping partial files and resume state */
    flux_pool_close_all();                      /* ...and says goodbye to the servers it was keeping connections for */
    flux_ipc_server_close(&g_ipc_server);
    flux_log(1, "goodbye.");

    return rc < 0 ? 1 : 0;
}
