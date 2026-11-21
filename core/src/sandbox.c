/* FluxDM — core/src/sandbox.c
 * No new privileges and a system call deny-list. sandbox.h says what and why; this file says how.
 *
 * The filter is classic BPF, assembled here from the tables below with symbolic labels so that no jump distance is
 * counted by hand. Its shape:
 *
 *      arch is not ours                      -> kill the process
 *      x86-64: the x32 bit is set            -> kill the process
 *      nr is in the refused table            -> fail with deny_errno
 *      clone3                                -> ENOSYS (glibc then uses clone, whose flags are readable)
 *      clone with a CLONE_NEW* flag          -> fail with deny_errno
 *      socket with a family we never use     -> fail with deny_errno
 *      ioctl TIOCSTI or TIOCLINUX            -> fail with deny_errno
 *      anything else                         -> allow
 */

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "sandbox.h"

#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <sys/prctl.h>

#ifndef PR_SET_NO_NEW_PRIVS
#define PR_SET_NO_NEW_PRIVS 38
#endif

#if defined(__linux__) && (defined(__x86_64__) || defined(__aarch64__)) && \
    defined(__BYTE_ORDER__) && __BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__
#define FLUX_SECCOMP 1
#endif

int flux_sandbox_no_new_privs(void) {
    return prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) == 0 ? 0 : -1;
}

#ifndef FLUX_SECCOMP

int flux_sandbox_seccomp(int deny_errno) {
    (void)deny_errno;
    return 0;
}

#else /* FLUX_SECCOMP */

#include <asm/unistd.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <sched.h>
#include <sys/ioctl.h>
#include <sys/socket.h>

#if defined(__x86_64__)
#define FLUX_AUDIT_ARCH AUDIT_ARCH_X86_64
#define FLUX_X32_BIT    0x40000000u         /* x32 system calls are numbered from here: another table */
#else
#define FLUX_AUDIT_ARCH AUDIT_ARCH_AARCH64
#endif

#ifndef CLONE_NEWCGROUP
#define CLONE_NEWCGROUP 0x02000000      /* Linux 4.6 */
#endif
#ifndef SECCOMP_RET_KILL_PROCESS
#define SECCOMP_RET_KILL_PROCESS 0x80000000U  /* Linux 4.14; an older kernel kills the thread, which is as good */
#endif

/* A sanitizer's leak checker stops the world with ptrace, so a sanitized build must be allowed it. */
#if defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_THREAD__)
#define FLUX_SANITIZED 1
#elif defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(thread_sanitizer) || __has_feature(memory_sanitizer)
#define FLUX_SANITIZED 1
#endif
#endif
#ifndef FLUX_SANITIZED
#define FLUX_SANITIZED 0
#endif

/* ── What is refused ──────────────────────────────────────────────────────── */

/* Numbers that no kernel header may be missing: calls added after Linux 5.2 are numbered the same on every
 * architecture, and a build against older headers must still refuse them on a newer kernel. The unit test checks each
 * against the headers it is built with. */
#define NR_IO_URING_SETUP     425
#define NR_IO_URING_ENTER     426
#define NR_IO_URING_REGISTER  427
#define NR_OPEN_TREE          428
#define NR_MOVE_MOUNT         429
#define NR_FSOPEN             430
#define NR_FSCONFIG           431
#define NR_FSMOUNT            432
#define NR_FSPICK             433
#define NR_CLONE3             435
#define NR_PIDFD_GETFD        438
#define NR_MOUNT_SETATTR      442
#define NR_QUOTACTL_FD        443

static const unsigned k_refused[] = {
    /* starting other programs */
#ifdef __NR_execve
    __NR_execve,
#endif
#ifdef __NR_execveat
    __NR_execveat,
#endif
    /* looking into, or taking things from, other processes */
#if !FLUX_SANITIZED && defined(__NR_ptrace)
    __NR_ptrace,
#endif
#ifdef __NR_process_vm_readv
    __NR_process_vm_readv,
#endif
#ifdef __NR_process_vm_writev
    __NR_process_vm_writev,
#endif
    NR_PIDFD_GETFD,
    /* namespaces, mounts and the root directory */
#ifdef __NR_unshare
    __NR_unshare,
#endif
#ifdef __NR_setns
    __NR_setns,
#endif
#ifdef __NR_mount
    __NR_mount,
#endif
#ifdef __NR_umount2
    __NR_umount2,
#endif
#ifdef __NR_pivot_root
    __NR_pivot_root,
#endif
#ifdef __NR_chroot
    __NR_chroot,
#endif
    NR_OPEN_TREE, NR_MOVE_MOUNT, NR_FSOPEN, NR_FSCONFIG, NR_FSMOUNT, NR_FSPICK, NR_MOUNT_SETATTR,
    /* the kernel and the hardware */
#ifdef __NR_init_module
    __NR_init_module,
#endif
#ifdef __NR_finit_module
    __NR_finit_module,
#endif
#ifdef __NR_delete_module
    __NR_delete_module,
#endif
#ifdef __NR_kexec_load
    __NR_kexec_load,
#endif
#ifdef __NR_kexec_file_load
    __NR_kexec_file_load,
#endif
#ifdef __NR_reboot
    __NR_reboot,
#endif
#ifdef __NR_swapon
    __NR_swapon,
#endif
#ifdef __NR_swapoff
    __NR_swapoff,
#endif
#ifdef __NR_acct
    __NR_acct,
#endif
#ifdef __NR_quotactl
    __NR_quotactl,
#endif
    NR_QUOTACTL_FD,
#ifdef __NR_syslog                          /* the kernel log (klogctl), not syslog(3), which writes to a socket */
    __NR_syslog,
#endif
#ifdef __NR_iopl
    __NR_iopl,
#endif
#ifdef __NR_ioperm
    __NR_ioperm,
#endif
#ifdef __NR_lookup_dcookie
    __NR_lookup_dcookie,
#endif
    /* clocks and names */
#ifdef __NR_settimeofday
    __NR_settimeofday,
#endif
#ifdef __NR_clock_settime
    __NR_clock_settime,
#endif
#ifdef __NR_clock_adjtime
    __NR_clock_adjtime,
#endif
#ifdef __NR_adjtimex
    __NR_adjtimex,
#endif
#ifdef __NR_sethostname
    __NR_sethostname,
#endif
#ifdef __NR_setdomainname
    __NR_setdomainname,
#endif
    /* kernel attack surface a downloader has no use for */
#ifdef __NR_bpf
    __NR_bpf,
#endif
#ifdef __NR_perf_event_open
    __NR_perf_event_open,
#endif
#ifdef __NR_userfaultfd
    __NR_userfaultfd,
#endif
    NR_IO_URING_SETUP, NR_IO_URING_ENTER, NR_IO_URING_REGISTER,
#ifdef __NR_keyctl
    __NR_keyctl,
#endif
#ifdef __NR_add_key
    __NR_add_key,
#endif
#ifdef __NR_request_key
    __NR_request_key,
#endif
#ifdef __NR_open_by_handle_at
    __NR_open_by_handle_at,
#endif
};

#define N_REFUSED (sizeof k_refused / sizeof k_refused[0])

/* Socket families the core uses: local clients (AF_UNIX), the network, and the resolver's route-table query
 * (AF_NETLINK, which glibc's getaddrinfo opens for AI_ADDRCONFIG). Every other family is kernel code that a
 * downloader never exercises and a flaw in it would be reachable by a local process. */
static const unsigned k_families[] = { AF_UNIX, AF_INET, AF_INET6, AF_NETLINK };

/* Every namespace flag clone(2) knows: all of them are in the low 32 bits of its first argument. */
#define CLONE_NS_MASK (CLONE_NEWNS | CLONE_NEWCGROUP | CLONE_NEWUTS | CLONE_NEWIPC | \
                       CLONE_NEWUSER | CLONE_NEWPID | CLONE_NEWNET)

/* ── A small BPF assembler ────────────────────────────────────────────────── */

#define PROG_MAX 256            /* the kernel accepts 4096; this program is about a hundred */
#define LAB_MAX  16
#define NO_LAB   (-1)           /* "the next instruction" for a jump target */

typedef struct {
    struct sock_filter insn[PROG_MAX];
    int                jt_lab[PROG_MAX];
    int                jf_lab[PROG_MAX];
    int                pos[LAB_MAX];            /* where a label was bound, or -1 */
    unsigned           n, nlab;
    int                bad;                     /* ran out of room, or a jump does not fit */
} bpf_t;

static void b_emit(bpf_t *b, uint16_t code, uint32_t k, int jt, int jf) {
    if (b->n >= PROG_MAX) { b->bad = 1; return; }
    b->insn[b->n].code = code;
    b->insn[b->n].jt   = 0;
    b->insn[b->n].jf   = 0;
    b->insn[b->n].k    = k;
    b->jt_lab[b->n]    = jt;
    b->jf_lab[b->n]    = jf;
    b->n++;
}

static void b_stmt(bpf_t *b, uint16_t code, uint32_t k) { b_emit(b, code, k, NO_LAB, NO_LAB); }

/* Conditional jump: to label `jt` if the test holds, to `jf` if not; NO_LAB falls through. */
static void b_jump(bpf_t *b, uint16_t code, uint32_t k, int jt, int jf) { b_emit(b, code, k, jt, jf); }

static int b_label(bpf_t *b) {
    if (b->nlab >= LAB_MAX) { b->bad = 1; return 0; }
    b->pos[b->nlab] = -1;
    return (int)b->nlab++;
}

static void b_bind(bpf_t *b, int lab) { b->pos[lab] = (int)b->n; }

static int b_offset(const bpf_t *b, unsigned from, int lab) {
    if (lab == NO_LAB) return 0;
    int to = b->pos[lab];
    if (to < 0) return -1;
    int off = to - (int)from - 1;
    return off >= 0 && off <= 255 ? off : -1;
}

/* Turn the labels into offsets. 0 on success. */
static int b_finish(bpf_t *b) {
    if (b->bad) return -1;
    for (unsigned i = 0; i < b->n; i++) {
        int t = b_offset(b, i, b->jt_lab[i]);
        int f = b_offset(b, i, b->jf_lab[i]);
        if (t < 0 || f < 0) return -1;
        b->insn[i].jt = (uint8_t)t;
        b->insn[i].jf = (uint8_t)f;
    }
    return 0;
}

#define LD_ABS      (BPF_LD  | BPF_W | BPF_ABS)
#define JEQ         (BPF_JMP | BPF_JEQ  | BPF_K)
#define JSET        (BPF_JMP | BPF_JSET | BPF_K)
#define RET         (BPF_RET | BPF_K)
#define OFF_NR      ((uint32_t)offsetof(struct seccomp_data, nr))
#define OFF_ARCH    ((uint32_t)offsetof(struct seccomp_data, arch))
#define OFF_ARG(i)  ((uint32_t)(offsetof(struct seccomp_data, args) + (i) * sizeof(uint64_t)))   /* low word: little-endian */

static void build(bpf_t *b, int deny_errno) {
    memset(b, 0, sizeof(*b));
    int allow = b_label(b), deny = b_label(b), nosys = b_label(b), kill_ = b_label(b);

    /* Whose system call table is this? A list of numbers means nothing in another one. */
    b_stmt(b, LD_ABS, OFF_ARCH);
    b_jump(b, JEQ, FLUX_AUDIT_ARCH, NO_LAB, kill_);
    b_stmt(b, LD_ABS, OFF_NR);
#ifdef FLUX_X32_BIT
    b_jump(b, JSET, FLUX_X32_BIT, kill_, NO_LAB);
#endif

    for (size_t i = 0; i < N_REFUSED; i++) b_jump(b, JEQ, k_refused[i], deny, NO_LAB);
    b_jump(b, JEQ, NR_CLONE3, nosys, NO_LAB);

    int skip = b_label(b);                                  /* clone: a new namespace is refused */
    b_jump(b, JEQ, (uint32_t)__NR_clone, NO_LAB, skip);
    b_stmt(b, LD_ABS, OFF_ARG(0));
    b_jump(b, JSET, CLONE_NS_MASK, deny, allow);
    b_bind(b, skip);

    skip = b_label(b);                                      /* socket: only the families the core uses */
    b_jump(b, JEQ, (uint32_t)__NR_socket, NO_LAB, skip);
    b_stmt(b, LD_ABS, OFF_ARG(0));
    for (size_t i = 0; i < sizeof k_families / sizeof k_families[0]; i++) b_jump(b, JEQ, k_families[i], allow, NO_LAB);
    b_stmt(b, RET, SECCOMP_RET_ERRNO | (uint32_t)deny_errno);
    b_bind(b, skip);

    skip = b_label(b);                                      /* ioctl: the two that type into a terminal */
    b_jump(b, JEQ, (uint32_t)__NR_ioctl, NO_LAB, skip);
    b_stmt(b, LD_ABS, OFF_ARG(1));
    b_jump(b, JEQ, TIOCSTI, deny, NO_LAB);
    b_jump(b, JEQ, TIOCLINUX, deny, allow);
    b_bind(b, skip);

    b_bind(b, allow); b_stmt(b, RET, SECCOMP_RET_ALLOW);
    b_bind(b, deny);  b_stmt(b, RET, SECCOMP_RET_ERRNO | (uint32_t)deny_errno);
    b_bind(b, nosys); b_stmt(b, RET, SECCOMP_RET_ERRNO | (uint32_t)ENOSYS);
    b_bind(b, kill_); b_stmt(b, RET, SECCOMP_RET_KILL_PROCESS);
}

int flux_sandbox_seccomp(int deny_errno) {
    if (deny_errno < 1 || deny_errno > 4095) { errno = EINVAL; return -1; }

    bpf_t b;
    build(&b, deny_errno);
    if (b_finish(&b) < 0) { errno = E2BIG; return -1; }       /* a table grew past what the assembler can place */

    /* Without no_new_privs the kernel wants CAP_SYS_ADMIN for this. */
    if (flux_sandbox_no_new_privs() < 0) return -1;

    struct sock_fprog prog = { .len = (unsigned short)b.n, .filter = b.insn };
    if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &prog, 0, 0) < 0) return -1;
    return (int)N_REFUSED;
}

#endif /* FLUX_SECCOMP */
