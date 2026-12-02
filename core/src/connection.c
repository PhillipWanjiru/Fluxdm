/* FluxDM — core/src/connection.c */

#include "../include/connection.h"
#include "../include/errors.h"
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <stdio.h>
#include <unistd.h>

/* Headers and chunk framing are all that ever pass through this buffer —
 * identity-encoded bodies are read straight into the segment's write buffer
 * (see segment.c) — so 64 KiB is plenty and keeps 64 segments cheap. */
#define RBUF_DEFAULT_CAP (64 * 1024)

/* ── Internal helpers ─────────────────────────────────────────────────────── */

static int set_nonblocking(int fd) {
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags == -1) return -1;
    return fcntl(fd, F_SETFL, flags | O_NONBLOCK);
}

static int set_socket_opts(int fd) {
    int yes = 1;
    /* TCP_NODELAY — disable Nagle; we send full HTTP requests at once */
    if (setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &yes, sizeof(yes)) < 0)
        return -1;

    /* SO_KEEPALIVE — detect dead connections */
    if (setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &yes, sizeof(yes)) < 0)
        return -1;

    /* Tune send/recv buffers */
    int sndbuf = FLUX_CONN_SNDBUF;
    int rcvbuf = FLUX_CONN_RCVBUF;
    setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &sndbuf, sizeof(sndbuf));
    setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &rcvbuf, sizeof(rcvbuf));

    return 0;
}

/* ── Lifecycle ────────────────────────────────────────────────────────────── */

flux_conn_t *flux_conn_new(const char *host, uint16_t port, int use_tls) {
    flux_conn_t *c = calloc(1, sizeof(*c));
    if (!c) {
        flux_set_error(FLUX_ERR_NOMEM, "flux_conn_new: calloc failed");
        return NULL;
    }

    c->rbuf = malloc(RBUF_DEFAULT_CAP);
    if (!c->rbuf) {
        free(c);
        flux_set_error(FLUX_ERR_NOMEM, "flux_conn_new: rbuf malloc failed");
        return NULL;
    }

    c->rbuf_cap   = RBUF_DEFAULT_CAP;
    c->fd         = -1;
    c->state      = CONN_STATE_IDLE;
    c->use_tls    = (uint8_t)(use_tls != 0);
    c->port       = port;
    c->keepalive  = 0;
    c->requests_left = UINT32_MAX;      /* the server has not said */
    c->pool_next  = NULL;

    strncpy(c->host, host, sizeof(c->host) - 1);
    return c;
}

void flux_conn_set_addr(flux_conn_t *c, const struct sockaddr *sa, socklen_t len) {
    if (!c || !sa || len == 0 || len > sizeof(c->addr)) return;
    memcpy(&c->addr, sa, len);
    c->addr_len = len;
}

/* Begin one non-blocking connect to `sa`. Returns the fd (state set to
 * CONNECTING) or -1. The connection is *always* reported as CONNECTING,
 * even if connect() succeeded instantly: the first EPOLLOUT then drives
 * flux_conn_finish_connect(), which is where TLS gets attached. Marking an
 * instant connect READY would skip the TLS handshake and send the request
 * in plaintext to a TLS port. */
static int connect_one(flux_conn_t *c, int family, int socktype, int protocol,
                       const struct sockaddr *sa, socklen_t salen) {
    int fd = socket(family, socktype, protocol);
    if (fd < 0) return -1;

    if (set_nonblocking(fd) < 0 || set_socket_opts(fd) < 0) {
        close(fd);
        return -1;
    }
    if (connect(fd, sa, salen) == 0 || errno == EINPROGRESS) {
        c->state = CONN_STATE_CONNECTING;
        return fd;
    }
    close(fd);
    return -1;
}

int flux_conn_start_connect(flux_conn_t *c) {
    int fd = -1;

    if (c->addr_len > 0) {
        /* Pre-resolved by the probe: no DNS. */
        fd = connect_one(c, c->addr.ss_family, SOCK_STREAM, 0,
                         (const struct sockaddr *)&c->addr, c->addr_len);
    } else {
        struct addrinfo hints = {0}, *res = NULL;
        char port_str[8];
        snprintf(port_str, sizeof(port_str), "%u", c->port);
        hints.ai_family   = AF_UNSPEC;
        hints.ai_socktype = SOCK_STREAM;

        int rc = getaddrinfo(c->host, port_str, &hints, &res);
        if (rc != 0) {
            flux_set_error(FLUX_ERR_DNS, "getaddrinfo(%s): %s",
                           c->host, gai_strerror(rc));
            return -1;
        }
        for (struct addrinfo *ai = res; ai && fd < 0; ai = ai->ai_next)
            fd = connect_one(c, ai->ai_family, ai->ai_socktype, ai->ai_protocol,
                             ai->ai_addr, ai->ai_addrlen);
        freeaddrinfo(res);
    }

    if (fd < 0) {
        flux_set_error(FLUX_ERR_CONNECT, "Cannot connect to %s:%u", c->host, c->port);
        return -1;
    }

    c->fd = fd;
    return 0;
}

/* Returns: 1 = fully ready (TCP connected, TLS done or not needed)
 *          0 = TLS handshake in progress, needs EPOLLIN to continue
 *          2 = TLS handshake in progress, needs EPOLLOUT to continue
 *         -1 = error
 *
 * A real TLS handshake against a real remote server almost always needs
 * multiple round trips. The previous version of this function called
 * flux_tls_attach() once and treated ANY non-negative result as "ready",
 * immediately proceeding to send the HTTP request over a connection
 * whose handshake hadn't actually finished — which left the segment
 * waiting on the wrong epoll direction forever with no error and no
 * progress. This was invisible throughout Phase 1 testing since every
 * test target was plain HTTP (no TLS at all), and only surfaced against
 * a real HTTPS server. */
int flux_conn_finish_connect(flux_conn_t *c) {
    if (c->state == CONN_STATE_READY) return 1;
    if (c->state != CONN_STATE_CONNECTING) {
        flux_set_error(FLUX_ERR_BAD_STATE, "finish_connect: not in CONNECTING state");
        return -1;
    }

    int err = 0;
    socklen_t len = sizeof(err);
    if (getsockopt(c->fd, SOL_SOCKET, SO_ERROR, &err, &len) < 0) {
        flux_set_syserror("getsockopt SO_ERROR");
        c->state = CONN_STATE_ERROR;
        return -1;
    }
    if (err != 0) {
        errno = err;
        flux_set_syserror("connect");
        c->state = CONN_STATE_ERROR;
        return -1;
    }

    /* Which peer answered, if it was not pinned: the pool keeps connections to the address that worked. */
    if (c->addr_len == 0) {
        struct sockaddr_storage peer;
        socklen_t plen = sizeof(peer);
        if (getpeername(c->fd, (struct sockaddr *)&peer, &plen) == 0 && plen <= sizeof(c->addr)) {
            memcpy(&c->addr, &peer, plen);
            c->addr_len = plen;
        }
    }

    /* TLS handshake if needed — delegated to https.c */
    if (c->use_tls) {
        /* flux_tls_attach() is defined in protocol/https.c */
        extern int flux_tls_attach(flux_conn_t *c);
        int rc = flux_tls_attach(c);
        if (rc < 0) {
            c->state = CONN_STATE_ERROR;
            return -1;
        }
        if (rc == 1) {
            c->state = CONN_STATE_READY;
            return 1;
        }
        /* rc is 0 (want read) or 2 (want write): TCP is connected but
         * the TLS handshake needs more steps. The segment layer moves
         * to SEG_TLS_SHAKE and re-arms epoll for whichever direction rc
         * indicates, then calls flux_conn_tls_handshake_continue() on
         * the next wakeup. */
        return rc;
    }

    c->state = CONN_STATE_READY;
    return 1;
}

/* Drives one more step of a TLS handshake already started by a prior
 * flux_conn_finish_connect() call. Same 1/0/2/-1 contract. */
int flux_conn_tls_handshake_continue(flux_conn_t *c) {
    extern int flux_tls_handshake_step(flux_conn_t *c);
    int rc = flux_tls_handshake_step(c);
    if (rc < 0) {
        c->state = CONN_STATE_ERROR;
        return -1;
    }
    if (rc == 1) {
        c->state = CONN_STATE_READY;
        return 1;
    }
    return rc;   /* 0 = want read, 2 = want write */
}

void flux_conn_close(flux_conn_t *c) {
    if (!c) return;
    if (c->tls) {
        extern void flux_tls_detach(flux_conn_t *c);
        flux_tls_detach(c);
    }
    if (c->fd >= 0) { close(c->fd); c->fd = -1; }
    free(c->rbuf);
    free(c);
}

/* ── I/O ──────────────────────────────────────────────────────────────────── */

ssize_t flux_conn_send(flux_conn_t *c, const void *buf, size_t len) {
    if (c->state != CONN_STATE_READY) {
        flux_set_error(FLUX_ERR_BAD_STATE, "send on non-ready connection");
        return -1;
    }

    ssize_t sent = 0;
    const uint8_t *ptr = buf;

    while ((size_t)sent < len) {
        ssize_t n;
        if (c->use_tls && c->tls) {
            extern ssize_t flux_tls_write(flux_conn_t *c, const void *b, size_t l);
            n = flux_tls_write(c, ptr + sent, len - (size_t)sent);
        } else {
            n = send(c->fd, ptr + sent, len - (size_t)sent, MSG_NOSIGNAL);
        }

        if (n < 0) {
            if (c->use_tls && c->tls) {
                /* flux_tls_write() already recorded the cause: WOULDBLOCK or TLS_IO */
                if (flux_last_error() == FLUX_ERR_WOULDBLOCK) return sent > 0 ? sent : -1;
                c->state = CONN_STATE_ERROR;
                return -1;
            }
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                flux_set_error(FLUX_ERR_WOULDBLOCK, "send EAGAIN");
                return sent > 0 ? sent : -1;
            }
            if (errno == EINTR) continue;
            flux_set_syserror("send");
            c->state = CONN_STATE_ERROR;
            return -1;
        }
        sent += n;
        c->bytes_sent += (uint64_t)n;
    }
    return sent;
}

ssize_t flux_conn_recv(flux_conn_t *c, void *buf, size_t len) {
    if (c->state != CONN_STATE_READY) {
        flux_set_error(FLUX_ERR_BAD_STATE, "recv on non-ready connection");
        return -1;
    }

    ssize_t n;
    if (c->use_tls && c->tls) {
        extern ssize_t flux_tls_read(flux_conn_t *c, void *b, size_t l);
        n = flux_tls_read(c, buf, len);
    } else {
        n = recv(c->fd, buf, len, 0);
    }

    if (n < 0) {
        if (c->use_tls && c->tls) {
            /* flux_tls_read() already recorded the cause: WOULDBLOCK or TLS_IO */
            if (flux_last_error() != FLUX_ERR_WOULDBLOCK) c->state = CONN_STATE_ERROR;
            return -1;
        }
        if (errno == EAGAIN || errno == EWOULDBLOCK) {
            flux_set_error(FLUX_ERR_WOULDBLOCK, "recv EAGAIN");
            return -1;
        }
        if (errno == EINTR) {
            flux_set_error(FLUX_ERR_WOULDBLOCK, "recv interrupted");
            return -1;                 /* level-triggered epoll will call again */
        }
        flux_set_syserror("recv");
        c->state = CONN_STATE_ERROR;
        return -1;
    }
    if (n == 0) { c->state = CONN_STATE_CLOSED; }
    c->bytes_recv += (uint64_t)n;
    return n;
}

/* Fill the ring buffer from the socket */
ssize_t flux_conn_fill(flux_conn_t *c) {
    /* Empty buffer: rewind so the whole capacity is available again without
     * a compaction memmove. */
    if (c->rbuf_start == c->rbuf_end) c->rbuf_start = c->rbuf_end = 0;

    /* Available space — ring buffer is linear (end never wraps in this impl) */
    size_t space = c->rbuf_cap - c->rbuf_end;
    if (space == 0) {
        /* Compact: slide data to start */
        size_t used = c->rbuf_end - c->rbuf_start;
        memmove(c->rbuf, c->rbuf + c->rbuf_start, used);
        c->rbuf_start = 0;
        c->rbuf_end   = used;
        space = c->rbuf_cap - c->rbuf_end;
        if (space == 0) {
            /* Buffer full — caller must drain before filling */
            flux_set_error(FLUX_ERR_WOULDBLOCK, "ring buffer full");
            return -1;
        }
    }

    ssize_t n = flux_conn_recv(c, c->rbuf + c->rbuf_end, space);
    if (n > 0) c->rbuf_end += (size_t)n;
    return n;
}

size_t flux_conn_drain(flux_conn_t *c, void *buf, size_t len) {
    size_t avail = c->rbuf_end - c->rbuf_start;
    size_t take  = avail < len ? avail : len;
    if (take > 0 && buf) memcpy(buf, c->rbuf + c->rbuf_start, take);
    c->rbuf_start += take;
    return take;
}

size_t flux_conn_peek(const flux_conn_t *c, void *buf, size_t len) {
    size_t avail = c->rbuf_end - c->rbuf_start;
    size_t take  = avail < len ? avail : len;
    if (take > 0 && buf) memcpy(buf, c->rbuf + c->rbuf_start, take);
    return take;
}

size_t flux_conn_buffered(const flux_conn_t *c) {
    return c->rbuf_end - c->rbuf_start;
}

/* ── Pool ─────────────────────────────────────────────────────────────────── */

/* The list is ordered by when the connections went idle, the latest first, so a take finds the freshest and a cap
 * gives up the stalest. Everything below that touches it holds pool_lock; closing a connection (which for https says
 * goodbye to the peer) never does: the ones to close are unlinked first and closed after the lock is let go. */
static pthread_mutex_t pool_lock = PTHREAD_MUTEX_INITIALIZER;
static flux_conn_t    *pool_head;
static int             pool_count;
static uint32_t        pool_idle_ms = FLUX_CONN_IDLE_DEFAULT_S * 1000u;

static void close_chain(flux_conn_t *c) {
    while (c) {
        flux_conn_t *next = c->pool_next;
        c->pool_next = NULL;
        flux_conn_close(c);
        c = next;
    }
}

/* Unlink what has been idle for too long and return it as a chain, for the caller to close. */
static flux_conn_t *unlink_expired_locked(uint64_t now_ms) {
    flux_conn_t *dead = NULL;
    flux_conn_t **pp = &pool_head;
    while (*pp) {
        flux_conn_t *c = *pp;
        if (now_ms >= c->idle_until_ms) {
            *pp = c->pool_next;
            pool_count--;
            c->pool_next = dead;
            dead = c;
        } else {
            pp = &c->pool_next;
        }
    }
    return dead;
}

static int same_peer(const struct sockaddr_storage *a, socklen_t alen,
                     const struct sockaddr_storage *b, socklen_t blen) {
    if (a->ss_family != b->ss_family) return 0;
    if (a->ss_family == AF_INET && alen >= sizeof(struct sockaddr_in) && blen >= sizeof(struct sockaddr_in)) {
        const struct sockaddr_in *x = (const struct sockaddr_in *)a, *y = (const struct sockaddr_in *)b;
        return x->sin_port == y->sin_port && x->sin_addr.s_addr == y->sin_addr.s_addr;
    }
    if (a->ss_family == AF_INET6 && alen >= sizeof(struct sockaddr_in6) && blen >= sizeof(struct sockaddr_in6)) {
        const struct sockaddr_in6 *x = (const struct sockaddr_in6 *)a, *y = (const struct sockaddr_in6 *)b;
        return x->sin6_port == y->sin6_port && x->sin6_scope_id == y->sin6_scope_id &&
               memcmp(&x->sin6_addr, &y->sin6_addr, sizeof(x->sin6_addr)) == 0;
    }
    return alen == blen && memcmp(a, b, alen) == 0;
}

static int same_server(const flux_conn_t *c, const char *host, uint16_t port, int tls) {
    return c->port == port && c->use_tls == (uint8_t)(tls != 0) && strcasecmp(c->host, host) == 0;
}

int flux_pool_set_idle_ms(uint32_t ms) {
    if (ms > FLUX_CONN_IDLE_CEILING_S * 1000u) {
        flux_set_error(FLUX_ERR_BAD_STATE, "an idle connection cannot be kept for more than %d seconds",
                       FLUX_CONN_IDLE_CEILING_S);
        return -1;
    }
    pthread_mutex_lock(&pool_lock);
    pool_idle_ms = ms;
    pthread_mutex_unlock(&pool_lock);
    if (ms == 0) flux_pool_close_all();
    return 0;
}

uint32_t flux_pool_idle_ms(void) {
    pthread_mutex_lock(&pool_lock);
    uint32_t ms = pool_idle_ms;
    pthread_mutex_unlock(&pool_lock);
    return ms;
}

int flux_pool_enabled(void) { return flux_pool_idle_ms() != 0; }

uint32_t flux_pool_keep_ms(const flux_conn_t *c) {
    uint32_t keep = flux_pool_idle_ms();
    if (keep == 0 || c->requests_left == 0) return 0;
    if (c->idle_hint_ms != 0) {
        uint32_t margin = c->idle_hint_ms / 5;
        if (margin < FLUX_CONN_IDLE_MARGIN_MS) margin = FLUX_CONN_IDLE_MARGIN_MS;
        if (c->idle_hint_ms <= margin) return 0;            /* it is about to close it: not worth the trouble */
        if (c->idle_hint_ms - margin < keep) keep = c->idle_hint_ms - margin;
    }
    return keep;
}

/* Has the peer left an idle connection alone? Looks without taking anything: a connection that is still open and
 * quiet has nothing to read. Data is not quiet (a peer that sends what nobody asked for is not one whose next
 * response can be told from it), and neither is an end of stream (the peer closed the connection). Over TLS the
 * socket holds encrypted records, among them ones that mean nothing to the application (the session tickets TLS 1.3
 * sends after the handshake), so the layer above is asked: it takes what is its own and says "nothing yet". */
static int idle_conn_alive(flux_conn_t *c) {
    uint8_t b;
    if (c->use_tls && c->tls) {
        extern ssize_t flux_tls_read(flux_conn_t *c, void *b, size_t l);
        ssize_t n = flux_tls_read(c, &b, 1);
        return n < 0 && flux_last_error() == FLUX_ERR_WOULDBLOCK;
    }
    ssize_t n = recv(c->fd, &b, 1, MSG_PEEK | MSG_DONTWAIT);
    return n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK);
}

flux_conn_t *flux_pool_take(const char *host, uint16_t port, int tls,
                            const struct sockaddr *addr, socklen_t addr_len, uint64_t now_ms) {
    struct sockaddr_storage want;
    if (addr && addr_len > 0 && addr_len <= sizeof(want)) {
        memset(&want, 0, sizeof(want));
        memcpy(&want, addr, addr_len);
    } else {
        addr_len = 0;
    }

    for (;;) {
        flux_conn_t *found = NULL;

        pthread_mutex_lock(&pool_lock);
        flux_conn_t *dead = unlink_expired_locked(now_ms);
        for (flux_conn_t **pp = &pool_head; *pp; pp = &(*pp)->pool_next) {
            flux_conn_t *c = *pp;
            if (!same_server(c, host, port, tls)) continue;
            if (addr_len > 0 && !same_peer(&c->addr, c->addr_len, &want, addr_len)) continue;
            *pp = c->pool_next;
            pool_count--;
            c->pool_next = NULL;
            found = c;
            break;
        }
        pthread_mutex_unlock(&pool_lock);
        close_chain(dead);

        if (!found) return NULL;
        if (idle_conn_alive(found)) {
            found->bytes_sent = found->bytes_recv = 0;
            found->reused = 1;
            return found;
        }
        flux_conn_close(found);                /* the peer is gone: look for the next one */
    }
}

int flux_conn_went_stale(const flux_conn_t *c, flux_error_t err) {
    return c && c->reused && c->bytes_recv == 0 && err != FLUX_ERR_TIMEOUT_;
}

void flux_pool_give(flux_conn_t *c, uint64_t now_ms) {
    if (!c) return;
    uint32_t keep = flux_pool_keep_ms(c);
    if (keep == 0 || !c->keepalive || c->state != CONN_STATE_READY || c->fd < 0 || c->addr_len == 0 ||
        flux_conn_buffered(c) != 0) {
        flux_conn_close(c);
        return;
    }
    c->rbuf_start = c->rbuf_end = 0;
    c->reused = 0;
    c->idle_until_ms = now_ms + keep;

    pthread_mutex_lock(&pool_lock);
    flux_conn_t *drop = unlink_expired_locked(now_ms);

    /* Room: of this server first, then of all. The list runs from the newest to the oldest, so the last of a kind is
     * the one to let go. */
    int same = 0;
    flux_conn_t **oldest_same = NULL;
    for (flux_conn_t **pp = &pool_head; *pp; pp = &(*pp)->pool_next)
        if (same_server(*pp, c->host, c->port, c->use_tls)) { same++; oldest_same = pp; }
    if (same >= FLUX_CONN_POOL_PER_HOST && oldest_same) {
        flux_conn_t *old = *oldest_same;
        *oldest_same = old->pool_next;
        pool_count--;
        old->pool_next = drop;
        drop = old;
    }
    if (pool_count >= FLUX_CONN_POOL_MAX) {
        flux_conn_t **pp = &pool_head;
        while (*pp && (*pp)->pool_next) pp = &(*pp)->pool_next;
        flux_conn_t *old = *pp;
        if (old) {
            *pp = NULL;
            pool_count--;
            old->pool_next = drop;
            drop = old;
        }
    }
    c->pool_next = pool_head;
    pool_head = c;
    pool_count++;
    pthread_mutex_unlock(&pool_lock);
    close_chain(drop);
}

void flux_pool_drop_host(const char *host, uint16_t port) {
    flux_conn_t *drop = NULL;
    pthread_mutex_lock(&pool_lock);
    flux_conn_t **pp = &pool_head;
    while (*pp) {
        flux_conn_t *c = *pp;
        if (c->port == port && strcasecmp(c->host, host) == 0) {
            *pp = c->pool_next;
            pool_count--;
            c->pool_next = drop;
            drop = c;
        } else {
            pp = &c->pool_next;
        }
    }
    pthread_mutex_unlock(&pool_lock);
    close_chain(drop);
}

void flux_pool_reap(uint64_t now_ms) {
    pthread_mutex_lock(&pool_lock);
    flux_conn_t *dead = unlink_expired_locked(now_ms);
    pthread_mutex_unlock(&pool_lock);
    close_chain(dead);
}

void flux_pool_close_all(void) {
    pthread_mutex_lock(&pool_lock);
    flux_conn_t *all = pool_head;
    pool_head = NULL;
    pool_count = 0;
    pthread_mutex_unlock(&pool_lock);
    close_chain(all);
}

int flux_pool_idle_count(void) {
    pthread_mutex_lock(&pool_lock);
    int n = pool_count;
    pthread_mutex_unlock(&pool_lock);
    return n;
}
