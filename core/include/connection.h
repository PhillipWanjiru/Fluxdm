/* FluxDM — core/include/connection.h
 * Non-blocking TCP connection with optional TLS, and the pool that keeps idle ones for the next request.
 */
#pragma once

#include "errors.h"
#include <stdint.h>
#include <stddef.h>
#include <netdb.h>          /* addrinfo */

/* ── Tunables ─────────────────────────────────────────────────────────────── */
#define FLUX_CONN_POOL_MAX        64      /* idle connections kept, all servers together          */
#define FLUX_CONN_POOL_PER_HOST   8       /* ...of them to one host and port (the usual segments) */
#define FLUX_CONN_IDLE_DEFAULT_S  10      /* seconds an idle connection is kept unless told        */
#define FLUX_CONN_IDLE_CEILING_S  120     /* the most --idle-timeout allows                        */
#define FLUX_CONN_IDLE_MARGIN_MS  1000    /* stop using a connection this long before the server
                                           * said it would close it (or a fifth of that, if more)  */
#define FLUX_CONN_CONNECT_TOMS  10000   /* connect timeout milliseconds       */
#define FLUX_CONN_RECV_TOMS     30000   /* recv timeout milliseconds          */
#define FLUX_CONN_SEND_TOMS     15000   /* send timeout milliseconds          */
#define FLUX_CONN_SNDBUF        (128 * 1024)
#define FLUX_CONN_RCVBUF        (512 * 1024)

/* ── Connection state ─────────────────────────────────────────────────────── */
typedef enum {
    CONN_STATE_IDLE        = 0,
    CONN_STATE_RESOLVING   = 1,
    CONN_STATE_CONNECTING  = 2,
    CONN_STATE_READY       = 3,
    CONN_STATE_CLOSED      = 4,
    CONN_STATE_ERROR       = 5,
} conn_state_t;

/* ── Opaque TLS context ───────────────────────────────────────────────────── */
typedef struct flux_tls flux_tls_t;

/* ── Connection object ────────────────────────────────────────────────────── */
typedef struct flux_conn {
    int          fd;
    conn_state_t state;
    uint8_t      use_tls;
    flux_tls_t  *tls;               /* NULL for plain HTTP              */

    char         host[256];
    uint16_t     port;

    /* Optional pre-resolved peer address. When addr_len > 0 the connect
     * goes straight to it and skips DNS entirely — the probe resolves the
     * host once and every segment reuses the address that actually worked
     * (which also avoids retrying a dead IPv6 address on every segment). */
    struct sockaddr_storage addr;
    socklen_t    addr_len;

    /* Read buffer: bytes [rbuf_start, rbuf_end) are unread. Linear, compacted by
     * flux_conn_fill() when it runs out of room at the end. */
    uint8_t     *rbuf;
    size_t       rbuf_cap;
    size_t       rbuf_start;        /* read cursor                      */
    size_t       rbuf_end;          /* write cursor                     */

    uint64_t     bytes_sent;
    uint64_t     bytes_recv;

    /* What the last response said about the connection (set by flux_http_read_head). Whether the connection can be
     * reused is decided when the response has been read to its last byte, not here. */
    int          keepalive;         /* 1 unless the server said it closes the connection after the response  */
    uint32_t     idle_hint_ms;      /* Keep-Alive: timeout, the time the server leaves it open when idle; 0 = not said */
    uint32_t     requests_left;     /* Keep-Alive: max, requests it will still take; UINT32_MAX = not said */

    /* The pool's. */
    int          reused;            /* taken from the pool, and no response byte has come since the request went out */
    uint64_t     idle_until_ms;     /* in the pool: no longer trusted after this time                          */
    struct flux_conn *pool_next;    /* the pool's list                                                         */
} flux_conn_t;

/* ── Lifecycle ────────────────────────────────────────────────────────────── */

/* Allocate a connection struct (does NOT connect yet). */
flux_conn_t *flux_conn_new(const char *host, uint16_t port, int use_tls);

/* Pin the peer address (skips getaddrinfo in flux_conn_start_connect). */
void flux_conn_set_addr(flux_conn_t *c, const struct sockaddr *sa, socklen_t len);

/* Initiate a non-blocking connect. Call flux_conn_finish_connect()
 * once epoll signals EPOLLOUT on the fd. Returns 0 on success. */
int flux_conn_start_connect(flux_conn_t *c);

/* Complete a non-blocking connect after EPOLLOUT fires. For https://
 * connections this also drives the first TLS handshake step, which
 * frequently does NOT finish in one call — check the return value:
 * 1 = ready, 0 = needs EPOLLIN, 2 = needs EPOLLOUT, -1 = error.
 * On 0 or 2, call flux_conn_tls_handshake_continue() on the next epoll
 * event for whichever direction was requested. */
int flux_conn_finish_connect(flux_conn_t *c);

/* Drives one more step of a TLS handshake that flux_conn_finish_connect()
 * left in progress. Same 1 / 0 / 2 / -1 contract. */
int flux_conn_tls_handshake_continue(flux_conn_t *c);

/* Close the connection and free all resources (including TLS). */
void flux_conn_close(flux_conn_t *c);

/* ── I/O ──────────────────────────────────────────────────────────────────── */

/* Write exactly len bytes. Returns bytes written or -1 on error.
 * May return FLUX_ERR_WOULDBLOCK — caller should wait for EPOLLOUT. */
ssize_t flux_conn_send(flux_conn_t *c, const void *buf, size_t len);

/* Read up to len bytes into buf. Returns bytes read or -1 on error.
 * Returns 0 on clean EOF. May return FLUX_ERR_WOULDBLOCK. */
ssize_t flux_conn_recv(flux_conn_t *c, void *buf, size_t len);

/* Fill the internal read buffer from the socket (call on EPOLLIN).
 * Returns bytes buffered, 0 on EOF, -1 on error. */
ssize_t flux_conn_fill(flux_conn_t *c);

/* Read from the buffer without touching the socket.
 * Returns bytes consumed. */
size_t flux_conn_drain(flux_conn_t *c, void *buf, size_t len);

/* Peek at buffered data without consuming it. */
size_t flux_conn_peek(const flux_conn_t *c, void *buf, size_t len);

/* Bytes currently buffered and ready to read. */
size_t flux_conn_buffered(const flux_conn_t *c);

/* ── Idle-connection pool ─────────────────────────────────────────────────────
 *
 * One pool for the whole process, safe to call from every thread. A connection that has carried a request whose
 * response was read to its very last byte, and that the server has not said it is closing, waits here for the next
 * request to the same server: the next one saves the connect, and over https the handshake.
 *
 * What is promised to the one who takes a connection: it is READY, its read buffer is empty, it belongs to the
 * host, port and scheme asked for (and to the peer address, when one is given), it has not been idle for longer than
 * the server said it would put up with, and when it was last looked at the peer had neither closed it nor sent
 * anything. What is not, and cannot be: that the peer will not close it a moment from now. Whoever takes a
 * connection therefore treats a failure before the first byte of the response as "the connection was stale", which
 * is nobody's fault, and repeats the request on a new connection (see `reused`).
 *
 * A connection holds no slot of the per-server limit in hostgate.h while it is idle. */

/* How long an idle connection is kept, in milliseconds. 0 turns reuse off: nothing is kept, nothing is returned,
 * and what is held now is closed. Above FLUX_CONN_IDLE_CEILING_S seconds is refused (-1). The default is
 * FLUX_CONN_IDLE_DEFAULT_S seconds. Meant to be set once at start-up. */
int      flux_pool_set_idle_ms(uint32_t ms);
uint32_t flux_pool_idle_ms(void);

/* 1 if connections are being kept: requests then leave the connection open, and say so by not saying Connection: close. */
int      flux_pool_enabled(void);

/* How long `c` may wait in the pool after a response: the time above, cut short to what the server said (less the
 * margin); 0 = not at all, because the server said it is closing, will take no more requests, or will not keep it
 * long enough to be worth it. */
uint32_t flux_pool_keep_ms(const flux_conn_t *c);

/* An idle connection to host:port (and over TLS, or not), or NULL. When addr is not NULL only a connection to that
 * peer address will do, so that the segments of a download stay on the address that worked for its probe. Prefers
 * the one that went idle last. `now_ms` is the monotonic time in milliseconds. */
flux_conn_t *flux_pool_take(const char *host, uint16_t port, int tls,
                            const struct sockaddr *addr, socklen_t addr_len, uint64_t now_ms);

/* Did `c`, a connection taken from the pool, break the way one does that the server closed in the meantime: before a
 * byte of the response came, and for a reason other than a timeout (`err` is the reason)? Nothing could have shown it
 * beforehand, and it says nothing about the server or the download, so the request is made again at once on a
 * connection of its own and no retry is spent. A timeout is not this: a server that was reached and said nothing has
 * not closed anything. */
int flux_conn_went_stale(const flux_conn_t *c, flux_error_t err);

/* Hand a connection back once its response has been read to the end. The pool takes it over either way: a
 * connection that cannot be kept (not READY, bytes of the response left unread, the server said it is closing, reuse
 * off) is closed here. At most FLUX_CONN_POOL_PER_HOST are kept for one host and port, FLUX_CONN_POOL_MAX in all;
 * the ones that have been idle longest give way. */
void flux_pool_give(flux_conn_t *c, uint64_t now_ms);

/* Close the idle connections to host:port, over TLS or not: the server has started refusing us (429, 503), and
 * connections held open against its limit do not help. */
void flux_pool_drop_host(const char *host, uint16_t port);

/* Close the ones that have been idle for too long. Called about once a second by the server loop. */
void flux_pool_reap(uint64_t now_ms);

/* Close every idle connection (shutdown). */
void flux_pool_close_all(void);

/* How many connections are idle in the pool. */
int  flux_pool_idle_count(void);
