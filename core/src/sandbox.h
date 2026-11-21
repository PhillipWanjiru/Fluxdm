/* FluxDM — core/src/sandbox.h
 *
 * What the core gives up before it touches the network.
 *
 * The core parses what strangers send it: response heads, chunk sizes, redirect targets, certificates, and frames
 * from its local clients. The parsers are fuzzed and run under sanitizers, and a defect that survives that is still
 * possible. This module limits what such a defect could do. A download manager never starts a program, looks into
 * another process, creates a namespace, loads a kernel module or reads the kernel log, so the core says so to the
 * kernel, once, at start-up, and the kernel keeps it to that.
 *
 * Two layers, both applied by main() before the first thread exists:
 *
 *   no_new_privs   a setuid or file-capability program started later gets no more than the core itself has. Always
 *                  applied; the core never starts a program, so nothing is lost.
 *   system calls   a seccomp filter that REFUSES the calls the core has no use for (a deny-list; see below). It is
 *                  on by default, and --no-seccomp or FLUXDM_NO_SECCOMP=1 turns it off.
 *
 * A deny-list, not an allow-list, on purpose. An allow-list is stronger on paper and breaks on the first libc,
 * NSS module or kernel that makes a call nobody listed, which for a daemon on somebody's desktop means a download
 * manager that stops working after an update. The deny-list cannot do that: it names calls that no part of the
 * core, of glibc's resolver or of OpenSSL makes. Moving to an allow-list is possible later; the test that starts
 * the whole suite under the filter is what would show a gap.
 *
 * What is refused (tests/test_unit_sandbox.c states each one independently of this file):
 *   - exec: execve, execveat (and with them the usual "spawn a shell" payload)
 *   - other processes: ptrace (except in sanitizer builds, whose leak checker needs it), process_vm_readv/writev,
 *     pidfd_getfd
 *   - namespaces, mounts, root: unshare, setns, mount and the new mount API, umount2, pivot_root, chroot, and clone
 *     with a CLONE_NEW* flag (clone3 answers ENOSYS, so that glibc falls back to clone, whose flags a filter can read)
 *   - kernel and hardware: module loading, kexec, reboot, swap, accounting, quota, the kernel log, ioperm/iopl
 *   - clocks and names: settimeofday, clock_settime, clock_adjtime, adjtimex, sethostname, setdomainname
 *   - kernel attack surface with no use here: bpf, perf_event_open, userfaultfd, io_uring, keyrings, file handles
 *   - ioctl TIOCSTI and TIOCLINUX, which type into the terminal the core was started from (an exec by other means)
 *   - sockets of any family but AF_UNIX, AF_INET, AF_INET6 and AF_NETLINK (the resolver asks the route table)
 * and any call made through another architecture's entry point (the 32-bit entry on x86-64, the x32 range) kills
 * the process, because a filter written for one system call table says nothing about another.
 *
 * A refused call fails with EPERM and the process carries on: a call that was needed after all shows up as a
 * failed operation in the log, not as a dead daemon.
 *
 * Only x86-64 and aarch64 (little-endian) have the filter; elsewhere flux_sandbox_seccomp() does nothing and says so.
 */
#pragma once

/* PR_SET_NO_NEW_PRIVS. 0 on success; -1 with errno set (a kernel older than 3.5). Cannot be undone. */
int flux_sandbox_no_new_privs(void);

/* Install the deny-list described above (setting no_new_privs first if that has not been done), for the calling
 * thread and every thread and process it creates from now on. Threads that already exist are NOT covered, so main()
 * calls this before it creates one: tests/test_core.py looks at every thread of a running core.
 *
 * deny_errno is what a refused call returns: EPERM in the core. The tests pass a value that no kernel path returns
 * for the arguments they use, so that "the filter refused it" and "the kernel would have refused it anyway" cannot be
 * confused. It must be 1..4095.
 *
 * Returns the number of calls refused by name (> 0) on success; 0 when this architecture or build has no filter;
 * -1 with errno set when the kernel refused it (no seccomp, or already too many filters). */
int flux_sandbox_seccomp(int deny_errno);
