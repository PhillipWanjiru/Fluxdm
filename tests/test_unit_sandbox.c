/* FluxDM — tests/test_unit_sandbox.c
 * Unit tests for core/src/sandbox.c: no_new_privs and the system call deny-list.
 *
 * The filter cannot be taken off once it is on, so every scenario runs in a child process that is forked for it and
 * reports each check through a pipe. The parent prints the lines and notices a child that dies.
 *
 * What a refused call returns is chosen by the test: ERFKILL, which no call made here can fail with. That is what
 * lets one check tell "the filter refused it" from "the kernel would have refused it anyway" (an unprivileged
 * caller gets EPERM from half of these). The calls are made with every argument set to -1, so that if the filter
 * were missing the kernel would reject them as malformed and not do anything.
 *
 * The list of calls that MUST be refused is written out below on its own, not read from sandbox.c, so that the
 * filter cannot lose one without this file failing; and the number the filter reports must equal the length of
 * this list, so that it cannot gain one without this file hearing of it.
 *
 * Built twice by tests/Makefile: with the sanitizers like every suite here, where ptrace must be left alone (the
 * leak checker needs it), and plain, which is the configuration the core ships in.
 *
 * Two scenarios end with the kernel killing the child on purpose. A desktop takes that for a crash and records it,
 * unless the child has given up its crash report first; see no_crash_report() below.
 *
 * Build / run:  cd tests && make unit-sandbox && ./test_unit_sandbox && ./test_unit_sandbox_plain
 */

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/netlink.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/random.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/syscall.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "../core/src/sandbox.h"

#if defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_THREAD__)
#define SANITIZED 1
#elif defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(thread_sanitizer) || __has_feature(memory_sanitizer)
#define SANITIZED 1
#endif
#endif
#ifndef SANITIZED
#define SANITIZED 0
#endif

#define SENTINEL ERFKILL                /* 132: nothing in this file can make a kernel path return it */

#define RESET  "\033[0m"
#define GREEN  "\033[92m"
#define RED    "\033[91m"
#define CYAN   "\033[96m"
#define BOLD   "\033[1m"
#define DIM    "\033[2m"

static int g_pass, g_fail, g_skip;
static int g_report = -1;               /* in a child: the pipe to the parent */

/* ── Reporting from a child ───────────────────────────────────────────────── */

static void say(char tag, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static void say(char tag, const char *fmt, ...) {
    char buf[400];
    buf[0] = tag;
    buf[1] = ' ';
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(buf + 2, sizeof(buf) - 4, fmt, ap);
    va_end(ap);
    if (n < 0) n = 0;
    if ((size_t)n > sizeof(buf) - 4) n = (int)sizeof(buf) - 4;
    buf[2 + n] = '\n';
    size_t len = (size_t)n + 3, off = 0;
    while (off < len) {
        ssize_t w = write(g_report, buf + off, len - off);
        if (w < 0 && errno == EINTR) continue;
        if (w <= 0) return;
        off += (size_t)w;
    }
}

#define CHECK(cond, ...)  do { if (cond) say('+', __VA_ARGS__); else say('-', __VA_ARGS__); } while (0)

/* A call made with every argument invalid; true when the filter (and not the kernel) refused it. */
static long g_ret;
static int refused(long nr) {
    errno = 0;
    g_ret = syscall(nr, -1L, -1L, -1L, -1L, -1L, -1L);
    return g_ret == -1 && errno == SENTINEL;
}

/* Install the filter in this child. 0 = on. Otherwise the scenario stops: skipped when the kernel or the container
 * does not offer seccomp filters at all, failed when it does and this one was not accepted. */
static int install(int *count) {
    errno = 0;
    int n = flux_sandbox_seccomp(SENTINEL);
    if (count) *count = n;
    if (n > 0) return 0;
    if (n == 0) { say('s', "this architecture has no filter, nothing to test"); return -1; }
    int e = errno;
    if (prctl(PR_GET_SECCOMP) < 0 || e == EPERM || e == EACCES) {
        say('s', "the kernel or container does not allow a seccomp filter here (%s)", strerror(e));
    } else {
        say('-', "the kernel refused the filter: %s", strerror(e));
    }
    return -1;
}

/* ── Crash reports ────────────────────────────────────────────────────────── */

/* Two scenarios end with the kernel killing their child with SIGSYS, which is what they test. SIGSYS is one of the
 * signals whose default action is to dump core, and a desktop takes a core dump for a crash: systemd-coredump (or
 * apport) records it, `coredumpctl` lists it, and the desktop may offer to report it.
 *
 * Lowering the core size limit does not prevent that. When core_pattern names a program (a line that starts with
 * "|", which is what both of those are), the kernel starts the program whatever the limit is, and only tells it the
 * limit. A process that is not dumpable is different: the kernel does not begin a dump for it at all, so no program
 * is started and nothing is recorded. The limit is lowered as well, for machines whose core_pattern is a file name.
 *
 * Only the children do this, never the parent. A crash of the test program itself (a bug in a test, a sanitizer
 * report) should still leave what a developer needs, and a child that dies when it should not is reported by the
 * parent as a failed check anyway. The core is not touched either: a crash of the real thing wants its dump. */
static void no_crash_report(void) {
    struct rlimit none = { 0, 0 };
    (void)prctl(PR_SET_DUMPABLE, 0, 0, 0, 0);
    (void)setrlimit(RLIMIT_CORE, &none);
}

/* ── The calls that must be refused, stated here independently of sandbox.c ── */

typedef struct { const char *name; long nr; } call_t;

#define C(n) { #n, __NR_##n },
static const call_t k_refused[] = {
    /* starting other programs */
#ifdef __NR_execve
    C(execve)
#endif
#ifdef __NR_execveat
    C(execveat)
#endif
    /* looking into, or taking things from, other processes */
#if !SANITIZED && defined(__NR_ptrace)
    C(ptrace)
#endif
#ifdef __NR_process_vm_readv
    C(process_vm_readv)
#endif
#ifdef __NR_process_vm_writev
    C(process_vm_writev)
#endif
    { "pidfd_getfd", 438 },
    /* namespaces, mounts and the root directory */
#ifdef __NR_unshare
    C(unshare)
#endif
#ifdef __NR_setns
    C(setns)
#endif
#ifdef __NR_mount
    C(mount)
#endif
#ifdef __NR_umount2
    C(umount2)
#endif
#ifdef __NR_pivot_root
    C(pivot_root)
#endif
#ifdef __NR_chroot
    C(chroot)
#endif
    { "open_tree", 428 }, { "move_mount", 429 }, { "fsopen", 430 }, { "fsconfig", 431 },
    { "fsmount", 432 }, { "fspick", 433 }, { "mount_setattr", 442 },
    /* the kernel and the hardware */
#ifdef __NR_init_module
    C(init_module)
#endif
#ifdef __NR_finit_module
    C(finit_module)
#endif
#ifdef __NR_delete_module
    C(delete_module)
#endif
#ifdef __NR_kexec_load
    C(kexec_load)
#endif
#ifdef __NR_kexec_file_load
    C(kexec_file_load)
#endif
#ifdef __NR_reboot
    C(reboot)
#endif
#ifdef __NR_swapon
    C(swapon)
#endif
#ifdef __NR_swapoff
    C(swapoff)
#endif
#ifdef __NR_acct
    C(acct)
#endif
#ifdef __NR_quotactl
    C(quotactl)
#endif
    { "quotactl_fd", 443 },
#ifdef __NR_syslog
    C(syslog)
#endif
#ifdef __NR_iopl
    C(iopl)
#endif
#ifdef __NR_ioperm
    C(ioperm)
#endif
#ifdef __NR_lookup_dcookie
    C(lookup_dcookie)
#endif
    /* clocks and names */
#ifdef __NR_settimeofday
    C(settimeofday)
#endif
#ifdef __NR_clock_settime
    C(clock_settime)
#endif
#ifdef __NR_clock_adjtime
    C(clock_adjtime)
#endif
#ifdef __NR_adjtimex
    C(adjtimex)
#endif
#ifdef __NR_sethostname
    C(sethostname)
#endif
#ifdef __NR_setdomainname
    C(setdomainname)
#endif
    /* kernel attack surface a downloader has no use for */
#ifdef __NR_bpf
    C(bpf)
#endif
#ifdef __NR_perf_event_open
    C(perf_event_open)
#endif
#ifdef __NR_userfaultfd
    C(userfaultfd)
#endif
    { "io_uring_setup", 425 }, { "io_uring_enter", 426 }, { "io_uring_register", 427 },
#ifdef __NR_keyctl
    C(keyctl)
#endif
#ifdef __NR_add_key
    C(add_key)
#endif
#ifdef __NR_request_key
    C(request_key)
#endif
#ifdef __NR_open_by_handle_at
    C(open_by_handle_at)
#endif
};
#define N_REFUSED ((int)(sizeof k_refused / sizeof k_refused[0]))

/* ── Scenarios (each runs in its own child) ───────────────────────────────── */

static void *thread_state(void *arg) {
    (void)arg;
    return (void *)(long)(prctl(PR_GET_SECCOMP) == 2 && prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) == 1);
}

static int status_field(const char *key) {          /* an integer field of /proc/self/status, or -1 */
    FILE *f = fopen("/proc/self/status", "r");
    if (!f) return -1;
    char line[256];
    int v = -1;
    size_t kl = strlen(key);
    while (fgets(line, sizeof line, f)) {
        if (strncmp(line, key, kl) == 0 && line[kl] == ':') { v = atoi(line + kl + 1); break; }
    }
    fclose(f);
    return v;
}

static int child_exit(pid_t p) {                    /* exit code of a forked child, or -1 */
    int st = 0;
    if (waitpid(p, &st, 0) < 0 || !WIFEXITED(st)) return -1;
    return WEXITSTATUS(st);
}

static void sc_no_new_privs(void) {
    CHECK(flux_sandbox_no_new_privs() == 0, "flux_sandbox_no_new_privs() succeeds");
    CHECK(prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) == 1, "no_new_privs is set afterwards");
    CHECK(status_field("NoNewPrivs") == 1, "/proc/self/status says NoNewPrivs: 1");
    pid_t p = fork();
    if (p == 0) _exit(prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) == 1 ? 0 : 1);
    CHECK(p > 0 && child_exit(p) == 0, "a process it starts has it too");
    CHECK(flux_sandbox_no_new_privs() == 0, "setting it twice is harmless");
}

/* What run() does to every child, and what a child that dies on purpose leaves behind. */
static void sc_no_report(void) {
    CHECK(prctl(PR_GET_DUMPABLE) == 0, "the child is not dumpable: the kernel starts no core dump, and no handler, for it");
    struct rlimit rl;
    CHECK(getrlimit(RLIMIT_CORE, &rl) == 0 && rl.rlim_cur == 0 && rl.rlim_max == 0, "its core size limit is 0");
    pid_t p = fork();
    if (p == 0) _exit(prctl(PR_GET_DUMPABLE) == 0 ? 0 : 1);
    CHECK(p > 0 && child_exit(p) == 0, "a process it forks is not dumpable either");

    /* The effect, on a machine that would have written a dump: a process killed by SIGSYS leaves none behind. */
    p = fork();
    if (p == 0) { signal(SIGSYS, SIG_DFL); raise(SIGSYS); _exit(0); }
    int st = 0;
    CHECK(p > 0 && waitpid(p, &st, 0) == p && WIFSIGNALED(st) && WTERMSIG(st) == SIGSYS && !WCOREDUMP(st),
          "a process of it that is killed by SIGSYS leaves no core dump");
}

static void sc_state(void) {
    int n;
    if (install(&n) < 0) return;
    CHECK(n == N_REFUSED, "the filter names exactly the %d calls this test lists (it says %d)", N_REFUSED, n);
    CHECK(prctl(PR_GET_SECCOMP) == 2, "the process is in filter mode");
    CHECK(status_field("Seccomp") == 2, "/proc/self/status says Seccomp: 2");
    CHECK(status_field("NoNewPrivs") == 1, "installing the filter set no_new_privs by itself");

    pthread_t t;
    void *ok = NULL;
    CHECK(pthread_create(&t, NULL, thread_state, NULL) == 0 && pthread_join(t, &ok) == 0 && ok != NULL,
          "a thread created afterwards is filtered, and a thread can still be created");
    pid_t p = fork();
    if (p == 0) _exit(prctl(PR_GET_SECCOMP) == 2 ? 0 : 1);
    CHECK(p > 0 && child_exit(p) == 0, "a process created afterwards is filtered, and fork still works");
}

static void sc_bad_errno(void) {
    int before = prctl(PR_GET_SECCOMP);                 /* a container may already have a filter on us */
    static const int bad[] = { 0, -1, 4096, 100000 };
    for (size_t i = 0; i < sizeof bad / sizeof bad[0]; i++) {
        errno = 0;
        int r = flux_sandbox_seccomp(bad[i]);
        CHECK(r == -1 && errno == EINVAL, "an errno of %d is refused with EINVAL", bad[i]);
    }
    CHECK(prctl(PR_GET_SECCOMP) == before, "and none of them changed the filter mode");
}

static void sc_refused(void) {
    if (install(NULL) < 0) return;
    for (int i = 0; i < N_REFUSED; i++) {
        int r = refused(k_refused[i].nr);
        CHECK(r, "%s (%ld) is refused", k_refused[i].name, k_refused[i].nr);
        if (!r) say('i', "    it returned %ld with errno %d (%s)", g_ret, errno, strerror(errno));
    }
#if SANITIZED
    errno = 0;
    long r = syscall(SYS_ptrace, -1L, -1L, -1L, -1L);
    CHECK(!(r == -1 && errno == SENTINEL), "ptrace is left alone in a sanitizer build, whose leak checker needs it");
#endif
}

static void sc_numbers(void) {
    /* The calls written as numbers in sandbox.c must be the ones the kernel headers name. */
#define SAME(name, num) CHECK(__NR_##name == (num), #name " is %d", (int)(num))
#ifdef __NR_io_uring_setup
    SAME(io_uring_setup, 425);
#endif
#ifdef __NR_io_uring_enter
    SAME(io_uring_enter, 426);
#endif
#ifdef __NR_io_uring_register
    SAME(io_uring_register, 427);
#endif
#ifdef __NR_open_tree
    SAME(open_tree, 428);
#endif
#ifdef __NR_move_mount
    SAME(move_mount, 429);
#endif
#ifdef __NR_fsopen
    SAME(fsopen, 430);
#endif
#ifdef __NR_fsconfig
    SAME(fsconfig, 431);
#endif
#ifdef __NR_fsmount
    SAME(fsmount, 432);
#endif
#ifdef __NR_fspick
    SAME(fspick, 433);
#endif
#ifdef __NR_clone3
    SAME(clone3, 435);
#endif
#ifdef __NR_pidfd_getfd
    SAME(pidfd_getfd, 438);
#endif
#ifdef __NR_mount_setattr
    SAME(mount_setattr, 442);
#endif
#ifdef __NR_quotactl_fd
    SAME(quotactl_fd, 443);
#endif
#undef SAME
    CHECK(1, "every call written as a number agrees with the kernel headers this was built against");
}

static void sc_clone(void) {
    if (install(NULL) < 0) return;
    static const struct { const char *name; unsigned long flag; } ns[] = {
        { "CLONE_NEWNS",     CLONE_NEWNS     }, { "CLONE_NEWCGROUP", CLONE_NEWCGROUP },
        { "CLONE_NEWUTS",    CLONE_NEWUTS    }, { "CLONE_NEWIPC",    CLONE_NEWIPC    },
        { "CLONE_NEWUSER",   CLONE_NEWUSER   }, { "CLONE_NEWPID",    CLONE_NEWPID    },
        { "CLONE_NEWNET",    CLONE_NEWNET    },
    };
    /* CLONE_THREAD without CLONE_SIGHAND is a combination the kernel rejects (EINVAL) before it creates anything:
     * a missing filter cannot leave a stray process behind. */
    for (size_t i = 0; i < sizeof ns / sizeof ns[0]; i++) {
        errno = 0;
        long r = syscall(SYS_clone, ns[i].flag | CLONE_THREAD, 0L, 0L, 0L, 0L);
        CHECK(r == -1 && errno == SENTINEL, "clone with %s is refused", ns[i].name);
    }
    errno = 0;
    long r = syscall(SYS_clone, (unsigned long)(CLONE_NEWUSER | CLONE_NEWNS | CLONE_NEWNET | CLONE_THREAD), 0L, 0L, 0L, 0L);
    CHECK(r == -1 && errno == SENTINEL, "clone with several namespace flags is refused");
    errno = 0;
    r = syscall(SYS_clone, (unsigned long)(CLONE_THREAD), 0L, 0L, 0L, 0L);
    CHECK(r == -1 && errno == EINVAL, "clone without one reaches the kernel, which rejects this malformed request (errno %d)", errno);

    errno = 0;
    r = syscall(435 /* clone3 */, 0L, 0L);
    CHECK(r == -1 && errno == ENOSYS, "clone3 answers ENOSYS, so that glibc falls back to clone (errno %d)", errno);

    pthread_t t;
    CHECK(pthread_create(&t, NULL, thread_state, NULL) == 0 && pthread_join(t, NULL) == 0, "pthread_create works through that fallback");
    pid_t p = fork();
    if (p == 0) _exit(0);
    CHECK(p > 0 && child_exit(p) == 0, "fork works");
}

static void sc_socket(void) {
    if (install(NULL) < 0) return;
    /* By number: an older glibc has no name for some of these. */
    static const struct { const char *name; int family; } no[] = {
        { "AF_UNSPEC", 0 },     { "AF_AX25", 3 },       { "AF_IPX", 4 },        { "AF_APPLETALK", 5 },
        { "AF_X25", 9 },        { "AF_KEY", 15 },       { "AF_PACKET", 17 },    { "AF_RDS", 21 },
        { "AF_CAN", 29 },       { "AF_TIPC", 30 },      { "AF_BLUETOOTH", 31 }, { "AF_ALG", 38 },
        { "AF_NFC", 39 },       { "AF_VSOCK", 40 },     { "AF_QIPCRTR", 42 },   { "family -1", -1 },
    };
    for (size_t i = 0; i < sizeof no / sizeof no[0]; i++) {
        errno = 0;
        int fd = socket(no[i].family, SOCK_STREAM, 0);
        CHECK(fd == -1 && errno == SENTINEL, "socket(%s) is refused", no[i].name);
        if (fd >= 0) close(fd);
    }
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    CHECK(fd >= 0, "socket(AF_UNIX) works");
    if (fd >= 0) close(fd);
    fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    CHECK(fd >= 0, "socket(AF_INET) works");
    if (fd >= 0) close(fd);
    errno = 0;
    fd = socket(AF_INET6, SOCK_STREAM | SOCK_CLOEXEC, 0);
    CHECK(fd >= 0 || errno == EAFNOSUPPORT, "socket(AF_INET6) works, or the kernel has no IPv6 (errno %d)", errno);
    if (fd >= 0) close(fd);
    errno = 0;
    fd = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC, NETLINK_ROUTE);
    CHECK(fd >= 0, "socket(AF_NETLINK, NETLINK_ROUTE), which the resolver opens, works (errno %d)", errno);
    if (fd >= 0) close(fd);
    int sv[2];
    CHECK(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0, "socketpair(AF_UNIX) works");
    close(sv[0]);
    close(sv[1]);
}

static void sc_ioctl(void) {
    if (install(NULL) < 0) return;
    int p[2];
    if (pipe(p) != 0) { say('-', "pipe: %s", strerror(errno)); return; }
    char c = 'x';
    /* On a pipe the kernel would answer ENOTTY: nothing can be typed anywhere if the filter is missing. */
    errno = 0;
    long r = syscall(SYS_ioctl, p[0], (long)TIOCSTI, &c);
    CHECK(r == -1 && errno == SENTINEL, "ioctl TIOCSTI (type into a terminal) is refused");
    errno = 0;
    r = syscall(SYS_ioctl, p[0], (long)TIOCLINUX, &c);
    CHECK(r == -1 && errno == SENTINEL, "ioctl TIOCLINUX is refused");
    struct winsize ws;
    errno = 0;
    r = syscall(SYS_ioctl, p[0], (long)TIOCGWINSZ, &ws);
    CHECK(r == -1 && errno == ENOTTY, "ioctl TIOCGWINSZ goes through (ENOTTY on a pipe, errno %d)", errno);
    int pending = -1;
    CHECK(write(p[1], "abc", 3) == 3 && ioctl(p[0], FIONREAD, &pending) == 0 && pending == 3, "ioctl FIONREAD works");
    close(p[0]);
    close(p[1]);
}

static void *add_one(void *arg) { __atomic_add_fetch((int *)arg, 1, __ATOMIC_SEQ_CST); return NULL; }
static volatile sig_atomic_t g_sig;
static void on_usr1(int s) { (void)s; g_sig = 1; }

/* What the core does all day, made under the filter: files, sockets, epoll, memory, threads, resolving, signals. */
static void sc_allowed(void) {
    if (install(NULL) < 0) return;

    /* files */
    char path[] = "/tmp/fluxsb_XXXXXX", path2[] = "/tmp/fluxsb_XXXXXX.moved";
    int fd = mkstemp(path);
    CHECK(fd >= 0, "mkstemp and open");
    if (fd >= 0) {
        char buf[16];
        CHECK(write(fd, "hello", 5) == 5, "write");
        CHECK(pwrite(fd, "J", 1, 0) == 1, "pwrite");
        CHECK(pread(fd, buf, 5, 0) == 5 && memcmp(buf, "Jello", 5) == 0, "pread");
        errno = 0;
        int fa = fallocate(fd, 0, 0, 65536);
        CHECK(fa == 0 || (errno != SENTINEL && errno != EPERM), "fallocate (or EOPNOTSUPP where the file system has none)");
        CHECK(ftruncate(fd, 131072) == 0, "ftruncate");
        CHECK(fsync(fd) == 0 && fdatasync(fd) == 0, "fsync and fdatasync");
        struct statvfs sv;
        CHECK(fstatvfs(fd, &sv) == 0, "fstatvfs");
        struct stat st;
        CHECK(fstat(fd, &st) == 0 && st.st_size == 131072, "fstat");
        snprintf(path2, sizeof path2, "%s.moved", path);
        CHECK(rename(path, path2) == 0, "rename");
        CHECK(stat(path2, &st) == 0, "stat");
        CHECK(unlink(path2) == 0, "unlink");
        close(fd);
    }

    /* pipes, events, epoll */
    int p[2];
    CHECK(pipe2(p, O_CLOEXEC | O_NONBLOCK) == 0, "pipe2");
    int ev = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
    int ep = epoll_create1(EPOLL_CLOEXEC);
    CHECK(ev >= 0 && ep >= 0, "eventfd and epoll_create1");
    struct epoll_event e = { .events = EPOLLIN, .data.fd = ev };
    CHECK(epoll_ctl(ep, EPOLL_CTL_ADD, ev, &e) == 0, "epoll_ctl");
    uint64_t one = 1;
    CHECK(write(ev, &one, sizeof one) == (ssize_t)sizeof one, "write to an eventfd");
    struct epoll_event out[2];
    CHECK(epoll_wait(ep, out, 2, 1000) == 1, "epoll_wait");
    struct pollfd pf = { .fd = p[0], .events = POLLIN };
    CHECK(poll(&pf, 1, 0) == 0, "poll");
    close(ev); close(ep); close(p[0]); close(p[1]);

    /* memory */
    void *m = mmap(NULL, 1 << 20, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    CHECK(m != MAP_FAILED, "mmap");
    if (m != MAP_FAILED) {
        CHECK(mprotect(m, 4096, PROT_READ) == 0, "mprotect");
        CHECK(madvise(m, 1 << 20, MADV_DONTNEED) == 0, "madvise");
        CHECK(munmap(m, 1 << 20) == 0, "munmap");
    }

    /* a TCP connection over the loopback, both ends here */
    int ls = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    struct sockaddr_in a = { .sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
    socklen_t al = sizeof a;
    int on = 1;
    CHECK(setsockopt(ls, SOL_SOCKET, SO_REUSEADDR, &on, sizeof on) == 0, "setsockopt");
    CHECK(bind(ls, (struct sockaddr *)&a, sizeof a) == 0 && listen(ls, 4) == 0 && getsockname(ls, (struct sockaddr *)&a, &al) == 0,
          "bind, listen, getsockname");
    int cs = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    CHECK(connect(cs, (struct sockaddr *)&a, sizeof a) == 0, "connect");
    int as = accept4(ls, NULL, NULL, SOCK_CLOEXEC);
    CHECK(as >= 0, "accept4");
    CHECK(setsockopt(cs, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on) == 0, "setsockopt TCP_NODELAY");
    char b[8];
    CHECK(send(cs, "ping", 4, MSG_NOSIGNAL) == 4 && recv(as, b, sizeof b, MSG_PEEK) == 4 && recv(as, b, sizeof b, 0) == 4,
          "send, recv with MSG_PEEK");
    CHECK(shutdown(cs, SHUT_RDWR) == 0, "shutdown");
    close(cs); close(as); close(ls);

    /* a name lookup: nsswitch, the NSS modules, and the route-table query behind AI_ADDRCONFIG */
    struct addrinfo hints, *res = NULL;
    memset(&hints, 0, sizeof hints);
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_flags    = AI_ADDRCONFIG;
    int gai = getaddrinfo("localhost", "80", &hints, &res);
    CHECK(gai == 0 && res != NULL, "getaddrinfo(\"localhost\") (%s)", gai == 0 ? "ok" : gai_strerror(gai));
    if (res) freeaddrinfo(res);

    /* threads, processes, signals, time */
    int counter = 0;
    pthread_t th[4];
    int started = 0;
    for (int i = 0; i < 4; i++) started += pthread_create(&th[i], NULL, add_one, &counter) == 0;
    for (int i = 0; i < started; i++) pthread_join(th[i], NULL);
    CHECK(started == 4 && counter == 4, "four threads start, run and join");

    pid_t pid = fork();
    if (pid == 0) _exit(7);
    CHECK(pid > 0 && child_exit(pid) == 7, "fork and waitpid");

    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_usr1;
    CHECK(sigaction(SIGUSR1, &sa, NULL) == 0 && kill(getpid(), SIGUSR1) == 0 && g_sig == 1, "sigaction and a delivered signal");

    struct timespec ts;
    CHECK(clock_gettime(CLOCK_MONOTONIC, &ts) == 0, "clock_gettime");
    struct timespec nap = { 0, 1000000 };
    CHECK(nanosleep(&nap, NULL) == 0, "nanosleep");
    unsigned char rnd[16];
    CHECK(getrandom(rnd, sizeof rnd, 0) == (ssize_t)sizeof rnd, "getrandom");
    struct rlimit rl;
    CHECK(getrlimit(RLIMIT_NOFILE, &rl) == 0 && setrlimit(RLIMIT_NOFILE, &rl) == 0, "getrlimit and setrlimit");
    struct utsname un;
    CHECK(uname(&un) == 0, "uname");
    CHECK(sched_yield() == 0, "sched_yield");
    CHECK(prctl(PR_SET_NAME, "fluxsb") == 0, "prctl PR_SET_NAME");
}

#if defined(__x86_64__)
/* The 32-bit entry point, as another system call table: getpid is 20 there. */
static long int80_getpid(void) {
    long ret;
    __asm__ volatile("int $0x80" : "=a"(ret) : "a"(20L) : "rcx", "rdx", "rsi", "rdi", "r8", "r9", "r10", "r11", "memory");
    return ret;
}
static void sc_int80(void) {
    if (install(NULL) < 0) return;
    long r = int80_getpid();
    say('-', "a call through the 32-bit entry point was not stopped (returned %ld)", r);
}
static void sc_x32(void) {
    if (install(NULL) < 0) return;
    long r = syscall(0x40000000L | __NR_getpid);
    say('-', "a call numbered in the x32 range was not stopped (returned %ld, errno %d)", r, errno);
}
static void probe_int80(void) { _exit(int80_getpid() == (long)getpid() ? 0 : 1); }
#endif

/* ── Running them ─────────────────────────────────────────────────────────── */

static void print_line(char tag, const char *text) {
    switch (tag) {
    case '+': printf("  %s✔%s  %s\n", GREEN, RESET, text); g_pass++; break;
    case '-': printf("  %s✘%s  %s\n", RED, RESET, text);   g_fail++; break;
    case 's': printf("  %s-  %s%s\n", DIM, text, RESET);   g_skip++; break;
    case 'i': printf("  %s%s%s\n", DIM, text, RESET); break;
    default:  printf("  %s✘%s  unreadable report line: %s\n", RED, RESET, text); g_fail++; break;
    }
}

/* Run fn in a child. expect_sig is 0 when the child must come back normally, or the signal that must end it. */
static void run(const char *title, void (*fn)(void), int expect_sig) {
    printf("\n%s%s── %s%s\n", BOLD, CYAN, title, RESET);
    fflush(NULL);
    int pfd[2];
    if (pipe(pfd) != 0) { print_line('-', "pipe failed"); return; }
    pid_t pid = fork();
    if (pid < 0) { print_line('-', "fork failed"); return; }
    if (pid == 0) {
        close(pfd[0]);
        g_report = pfd[1];
        no_crash_report();                  /* before anything that could end the process */
        fn();
        _exit(0);
    }
    close(pfd[1]);
    static char buf[1 << 16];
    size_t len = 0;
    for (;;) {
        ssize_t r = read(pfd[0], buf + len, sizeof(buf) - 1 - len);
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) break;
        len += (size_t)r;
        if (len >= sizeof(buf) - 1) break;
    }
    close(pfd[0]);
    buf[len] = '\0';
    for (char *line = strtok(buf, "\n"); line; line = strtok(NULL, "\n")) {
        if (line[0] && line[1] == ' ') print_line(line[0], line + 2);
    }
    int st = 0;
    waitpid(pid, &st, 0);
    char msg[160];
    if (expect_sig) {
        snprintf(msg, sizeof msg, "the process is killed by signal %d (SIGSYS) for the call it must not make", expect_sig);
        print_line(WIFSIGNALED(st) && WTERMSIG(st) == expect_sig ? '+' : '-', msg);
        if (WIFSIGNALED(st)) {
            print_line(WCOREDUMP(st) ? '-' : '+', "and it leaves no core dump, so no crash report on a desktop");
        }
    } else if (WIFSIGNALED(st)) {
        snprintf(msg, sizeof msg, "the child was killed by signal %d: a call it needs was stopped", WTERMSIG(st));
        print_line('-', msg);
    } else if (!WIFEXITED(st) || WEXITSTATUS(st) != 0) {
        snprintf(msg, sizeof msg, "the child ended with status %d", st);
        print_line('-', msg);
    }
}

int main(void) {
    printf("%s%sFluxDM — sandbox unit tests%s %s(%s build)%s\n", BOLD, CYAN, RESET, DIM,
           SANITIZED ? "sanitizer" : "plain, as shipped", RESET);

    run("no_new_privs", sc_no_new_privs, 0);
    run("the kernel headers agree with the numbers in sandbox.c", sc_numbers, 0);
    run("filter state: modes, threads and children", sc_state, 0);
    run("an unusable errno is refused", sc_bad_errno, 0);
    run("the calls a downloader never makes are refused", sc_refused, 0);
    run("namespaces cannot be created, clone3 falls back", sc_clone, 0);
    run("socket families", sc_socket, 0);
    run("ioctl that types into a terminal", sc_ioctl, 0);
    run("what the core does all day still works", sc_allowed, 0);
    run("the children of this test leave no crash report behind", sc_no_report, 0);
#if defined(__x86_64__)
    {
        /* The 32-bit entry only exists on kernels that were built, and booted, with it. */
        fflush(NULL);
        pid_t pr = fork();
        if (pr == 0) {                      /* where there is no such entry the probe ends with SIGSEGV */
            no_crash_report();
            signal(SIGSEGV, SIG_DFL);
            probe_int80();
        }
        int st = 0;
        if (pr > 0) waitpid(pr, &st, 0);
        if (WIFEXITED(st) && WEXITSTATUS(st) == 0) {
            run("a call through the 32-bit entry point (int 0x80) kills the process", sc_int80, SIGSYS);
        } else {
            printf("\n%s%s── a call through the 32-bit entry point (int 0x80)%s\n", BOLD, CYAN, RESET);
            print_line('s', "this kernel has no 32-bit entry point: not testable here");
        }
        run("a call in the x32 number range kills the process", sc_x32, SIGSYS);
    }
#endif

    printf("\n  Passed  : %d\n  Failed  : %d\n  Skipped : %d\n", g_pass, g_fail, g_skip);
    return g_fail == 0 ? 0 : 1;
}
