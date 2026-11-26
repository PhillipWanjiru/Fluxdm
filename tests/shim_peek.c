/* FluxDM — tests/shim_peek.c
 *
 * Preloaded into a core by tests/test_core.py (test_connection_reuse). Before the core reuses an idle connection it
 * looks at the socket with recv(MSG_PEEK): a server that has closed the connection, or has sent something nobody asked
 * for, shows there. This makes that look say "all quiet", whatever the socket holds, so that the core goes on to use a
 * connection the server has in fact closed. That is the race a real server wins now and then: it closes the idle
 * connection in the moment between the core's look and the core's request, and no look can ever rule it out. What the
 * core does next (repeat the request on a new connection, at once, without spending a retry) is what the test is for.
 *
 *   FLUXSHIM_PEEK=quiet     recv(..., MSG_PEEK, ...) fails with EAGAIN: nothing there, the peer is alive
 *
 * With the variable unset every call is the real one.
 *
 *   gcc -shared -fPIC -o shim_peek.so tests/shim_peek.c -ldl
 */

#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>

static int quiet(int flags) {
    const char *v = getenv("FLUXSHIM_PEEK");
    return (flags & MSG_PEEK) && v && strcmp(v, "quiet") == 0;
}

ssize_t recv(int fd, void *buf, size_t len, int flags) {
    static ssize_t (*real)(int, void *, size_t, int);
    if (quiet(flags)) { errno = EAGAIN; return -1; }
    if (!real) real = (ssize_t (*)(int, void *, size_t, int))dlsym(RTLD_NEXT, "recv");
    return real(fd, buf, len, flags);
}

/* The fortified form the compiler may choose when it cannot see that the length fits the buffer. */
ssize_t __recv_chk(int fd, void *buf, size_t len, size_t buflen, int flags) {
    static ssize_t (*real)(int, void *, size_t, size_t, int);
    if (quiet(flags)) { errno = EAGAIN; return -1; }
    if (!real) real = (ssize_t (*)(int, void *, size_t, size_t, int))dlsym(RTLD_NEXT, "__recv_chk");
    return real(fd, buf, len, buflen, flags);
}
