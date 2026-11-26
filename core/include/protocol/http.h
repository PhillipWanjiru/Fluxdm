/* FluxDM — core/include/protocol/http.h
 * HTTP/1.1 request building, response-head parsing and URL handling.
 *
 * Pure functions wherever possible (no sockets): URL parsing/resolution, the
 * request builder and the head parser all work on plain buffers so they can
 * be unit-tested without a network. The only connection-aware helper is
 * flux_http_read_head(), which peeks the connection's read buffer.
 */
#pragma once

/* Self-contained size constants — also defined in ipc/protocol.h.
 * Guard prevents redefinition when both are included. */
#ifndef FLUX_MAX_URL
#  define FLUX_MAX_URL  4096
#endif
#ifndef FLUX_MAX_PATH
#  define FLUX_MAX_PATH 1024
#endif

#include "../connection.h"
#include "../errors.h"
#include "../version.h"
#include <stdint.h>
#include <stddef.h>

#define HTTP_MAX_HEADER_LEN  16384   /* largest response head we accept   */
#define HTTP_MAX_REDIRECTS   10
#define HTTP_VERSION         "HTTP/1.1"
#define HTTP_USER_AGENT      "FluxDM/" FLUXDM_VERSION " (+https://github.com/PhillipWanjiru/Fluxdm)"

/* ── Parsed HTTP response head ────────────────────────────────────────────── */
typedef struct http_response {
    int      status;                    /* 200, 206, 301, 404 …           */
    char     reason[64];
    uint8_t  version_minor;             /* the x in HTTP/1.x              */

    uint8_t  has_content_length;
    uint64_t content_length;

    /* Content-Range (RFC 9110 section 14.4). Only a value that can be true is kept: a malformed one, one whose
     * last byte is before its first or not before the complete length, and a second one that disagrees with the
     * first set content_range_bad and leave has_content_range at 0. */
    uint8_t  has_content_range;         /* a usable value: a range, or the 416 form       */
    uint8_t  content_range_bad;         /* a value was sent and is not believed           */
    uint64_t content_range_start;
    uint64_t content_range_end;
    uint64_t content_range_total;       /* the complete length, if content_range_total_known */
    uint8_t  content_range_total_known; /* 0 when the server sent an asterisk: not "0 bytes" */
    uint8_t  content_range_unsat;       /* unsatisfied form of a 416      */

    uint8_t  chunked;                   /* Transfer-Encoding: chunked     */
    uint8_t  keepalive;                 /* connection may be reused       */

    /* Keep-Alive: timeout=5, max=1000 (RFC 2068 section 19.7.1.1: long obsolete, and still what Apache and many
     * others send). The first says how long the server leaves an idle connection open, the second how many more
     * requests it will take on this one. Both are hints from the server, so both are capped to what is sane. */
    uint8_t  has_keepalive_timeout;
    uint8_t  has_keepalive_max;
    uint32_t keepalive_timeout_s;       /* at most 86400                                               */
    uint32_t keepalive_max;             /* at most 10^9; 0 means this response is the last the server will give */
    uint8_t  accept_ranges;             /* 1 if the server supports ranges */
    uint32_t retry_after_s;             /* Retry-After in seconds, 0 = none */

    char     location[FLUX_MAX_URL];    /* redirect target                */
    char     content_type[128];
    char     etag[128];
    char     last_modified[64];
} http_response_t;

/* ── URL components ───────────────────────────────────────────────────────── */
typedef struct {
    char     scheme[8];       /* "http" or "https" (lower-cased)             */
    char     host[256];       /* without [] for IPv6 literals                */
    uint16_t port;
    char     path[FLUX_MAX_URL];   /* request-target: path + query, already
                                    * percent-encoded, always starts with '/' */
    char     userinfo[256];   /* "user:password" from the URL, or ""         */
} http_url_t;

/* ── URLs ─────────────────────────────────────────────────────────────────── */

/* Parse an http:// or https:// URL. Spaces and other characters that are
 * illegal in a request-target are percent-encoded (the way a browser does);
 * existing %XX escapes are kept; a #fragment is dropped.
 * Returns 0 on success, -1 with FLUX_ERR_HTTP_PARSE otherwise. */
int  http_url_parse(const char *url, http_url_t *out);

/* `url` without the user name and password of its authority ("http://u:p@host/f" -> "http://host/f"). The user
 * information is whatever precedes the LAST '@' of the authority, the rule http_url_parse uses; without a "://",
 * the authority is the text up to the first '/', '?' or '#' (after a leading "//"), so a broken URL that has no
 * scheme loses its password too. Copies at most out_len-1 bytes, always ends the output with NUL (when
 * out_len > 0) and returns its length. Everything that
 * writes a URL where somebody else can read it (a resume file, an error message) goes through this. */
size_t http_url_redact(const char *url, char *out, size_t out_len);

/* Resolve a Location header value (absolute, scheme-relative, absolute-path
 * or relative) against the URL it came from. Credentials embedded in `base`
 * are only inherited when the redirect stays on the same host. */
int  http_url_resolve(const http_url_t *base, const char *location, http_url_t *out);

/* 1 if the URL needs TLS. */
int  http_url_is_tls(const http_url_t *u);

/* "host" or "host:port" (port omitted when it is the scheme default; IPv6
 * literals bracketed) as it must appear in the Host header. */
int  http_host_header(const http_url_t *u, char *out, size_t cap);

/* ── Requests ─────────────────────────────────────────────────────────────── */

/* Build a GET request. When `ranged`, a Range header is added:
 * bytes=first-last, or bytes=first- when last == UINT64_MAX.
 * Always asks for identity encoding. `reuse` says whether the connection may be kept for another request: HTTP/1.1
 * connections are persistent unless a side says otherwise, so with reuse the request says nothing about it; without,
 * it says Connection: close.
 * Returns the request length, or -1 if it does not fit in `cap`. */
int  http_build_get(char *buf, size_t cap, const http_url_t *u,
                    int ranged, uint64_t first, uint64_t last, int reuse);

/* ── Responses ────────────────────────────────────────────────────────────── */

/* Parse a response head from a flat buffer (does not modify it).
 * Returns the number of bytes the head occupies (status line through the
 * blank line) when complete, 0 if more data is needed, -1 on a malformed
 * or oversized head (FLUX_ERR_HTTP_PARSE). `*r` is zeroed first. */
int  http_parse_head(http_response_t *r, const char *buf, size_t len);

/* Parse a head from the connection's read buffer and consume exactly the
 * head, leaving any body bytes buffered. 1 = done, 0 = incomplete, -1 = error.
 * On 1 the connection is also told what the response says about keeping it (keepalive, idle_hint_ms and
 * requests_left, see connection.h): whether it may go back to the pool is the pool's decision, made once the body
 * has been read to its end. */
int  flux_http_read_head(flux_conn_t *conn, http_response_t *out);

/* Same as flux_http_read_head(); kept under its original name. */
int  flux_http_parse_head_response(flux_conn_t *conn, http_response_t *out);

/* Map an HTTP status code to a flux_error_t. */
flux_error_t http_status_to_flux_error(int status);

/* 1 for statuses worth retrying with back-off (408, 425, 429, 500, 502-504). */
int  http_status_is_retryable(int status);

/* 1 for the statuses by which a server asks to be given a rest (429, 503): not
 * a fault of the request, so they are waited out rather than counted as
 * failures — see hostgate.h. */
int  http_status_is_pushback(int status);
