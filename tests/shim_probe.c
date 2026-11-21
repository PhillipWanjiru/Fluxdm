/* FluxDM — tests/shim_probe.c
 *
 * Preloaded into a real fluxdm-core by tests/test_core.py (test_sandbox). The first time the core connects to
 * anything, this makes three calls that a sandboxed core must not be able to make, from the thread that is
 * connecting (a download worker, created after the filter went on), and appends what they returned to the file
 * named by FLUXSHIM_OUT, one line:
 *
 *     pid=<process> tid=<thread> execve=<errno> unshare=<errno> socket=<errno>
 *
 * Every call is made with arguments the kernel rejects as malformed, so nothing happens if the filter is missing:
 *
 *     execve(NULL, NULL, NULL)          EFAULT without the filter, EPERM with it
 *     unshare(-1)                       EINVAL without the filter, EPERM with it
 *     socket(AF_ALG, SOCK_STREAM, 0)    ESOCKTNOSUPPORT or EAFNOSUPPORT without the filter, EPERM with it
 *
 * This is what shows that the binary that is shipped, with main() as written, refuses them in its own threads:
 * tests/test_unit_sandbox.c shows the filter itself, this shows that it is applied.
 *
 *   gcc -shared -fPIC -o shim_probe.so tests/shim_probe.c -ldl -lpthread
 */

#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

#define PROBE_AF_ALG 38

static pthread_once_t g_once = PTHREAD_ONCE_INIT;

static void probe(void) {
    const char *path = getenv("FLUXSHIM_OUT");
    if (!path) return;

    errno = 0;
    (void)syscall(SYS_execve, 0L, 0L, 0L);
    int e_exec = errno;

    errno = 0;
    (void)syscall(SYS_unshare, -1L);
    int e_unshare = errno;

    errno = 0;
    int fd = socket(PROBE_AF_ALG, SOCK_STREAM, 0);
    int e_socket = errno;
    if (fd >= 0) { close(fd); e_socket = 0; }

    char line[160];
    int n = snprintf(line, sizeof line, "pid=%ld tid=%ld execve=%d unshare=%d socket=%d\n",
                     (long)getpid(), (long)syscall(SYS_gettid), e_exec, e_unshare, e_socket);
    int out = open(path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0600);
    if (out >= 0) {
        if (n > 0) (void)!write(out, line, (size_t)n);
        close(out);
    }
}

int connect(int fd, const struct sockaddr *addr, socklen_t len) {
    static int (*real)(int, const struct sockaddr *, socklen_t);
    if (!real) real = (int (*)(int, const struct sockaddr *, socklen_t))dlsym(RTLD_NEXT, "connect");
    pthread_once(&g_once, probe);
    return real(fd, addr, len);
}
