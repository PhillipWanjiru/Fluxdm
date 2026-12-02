/* FluxDM — tests/test_unit.c
 * Self-contained unit test runner for all Phase 1 C modules.
 * No external test framework — pure C11.
 *
 * Build:
 *   cd tests && make unit
 * Run:
 *   ./test_unit
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <unistd.h>
#include <pthread.h>
#include <time.h>
#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sched.h>

/* Pull in the modules under test directly via source inclusion.
 * This avoids needing a shared library and keeps the test self-contained. */
#include "../core/include/errors.h"
#include "../core/include/bandwidth.h"
#include "../core/include/checksum.h"
#include "../core/include/resume.h"
#include "../core/include/hostgate.h"
#include "../core/include/connection.h"
#include "../core/include/protocol/http.h"

/* ── Tiny test framework ──────────────────────────────────────────────────── */
static int g_pass = 0;
static int g_fail = 0;
static int g_skip = 0;
static const char *g_suite = "";

#define RESET  "\033[0m"
#define GREEN  "\033[92m"
#define RED    "\033[91m"
#define YELLOW "\033[93m"
#define CYAN   "\033[96m"
#define BOLD   "\033[1m"
#define DIM    "\033[2m"

#define SUITE(name) \
    do { g_suite = name; \
         printf("\n%s%s── %s%s\n", BOLD, CYAN, name, RESET); } while(0)

#define EXPECT(expr) \
    do { \
        if (expr) { \
            printf("  %s✔%s  %s\n", GREEN, RESET, #expr); \
            g_pass++; \
        } else { \
            printf("  %s✘%s  %s  %s(%s:%d)%s\n", \
                   RED, RESET, #expr, DIM, __FILE__, __LINE__, RESET); \
            g_fail++; \
        } \
    } while(0)

#define EXPECT_EQ(a, b) \
    do { \
        long long _a = (long long)(a), _b = (long long)(b); \
        if (_a == _b) { \
            printf("  %s✔%s  %s == %s\n", GREEN, RESET, #a, #b); \
            g_pass++; \
        } else { \
            printf("  %s✘%s  %s == %s  (got %lld, expected %lld)  %s(%s:%d)%s\n", \
                   RED, RESET, #a, #b, _a, _b, DIM, __FILE__, __LINE__, RESET); \
            g_fail++; \
        } \
    } while(0)

#define EXPECT_STR(a, b) \
    do { \
        if (strcmp((a),(b)) == 0) { \
            printf("  %s✔%s  \"%s\"\n", GREEN, RESET, (a)); \
            g_pass++; \
        } else { \
            printf("  %s✘%s  expected \"%s\", got \"%s\"  %s(%s:%d)%s\n", \
                   RED, RESET, (b), (a), DIM, __FILE__, __LINE__, RESET); \
            g_fail++; \
        } \
    } while(0)

/* ── Suite 1: errors ──────────────────────────────────────────────────────── */
static void test_errors(void) {
    SUITE("errors.c");

    EXPECT_EQ(flux_last_error(), FLUX_OK);

    flux_set_error(FLUX_ERR_NOMEM, "out of memory: %d bytes", 1024);
    EXPECT_EQ(flux_last_error(), FLUX_ERR_NOMEM);
    EXPECT(strstr(flux_last_error_str(), "1024") != NULL);

    flux_set_error(FLUX_ERR_DNS, NULL);
    EXPECT_EQ(flux_last_error(), FLUX_ERR_DNS);
    EXPECT(strlen(flux_last_error_str()) > 0);

    flux_clear_error();
    EXPECT_EQ(flux_last_error(), FLUX_OK);

    /* strerror table */
    EXPECT_STR(flux_strerror(FLUX_OK),            "OK");
    EXPECT_STR(flux_strerror(FLUX_ERR_NOMEM),     "Out of memory");
    EXPECT_STR(flux_strerror(FLUX_ERR_DNS),       "DNS resolution failed");
    EXPECT_STR(flux_strerror(FLUX_ERR_DISK_WRITE),"Disk write failed");
    EXPECT_STR(flux_strerror(FLUX_ERR_LIMIT),     "Too many downloads");
    EXPECT_STR(flux_strerror(FLUX_ERR_UNKNOWN),   "Unknown error");

    /* syserror */
    errno = ENOENT;
    flux_set_syserror("test_open");
    EXPECT_EQ(flux_last_error(), FLUX_ERR_SYS);
    EXPECT(strstr(flux_last_error_str(), "test_open") != NULL);
}

/* ── Suite 2: errors — thread isolation ───────────────────────────────────── */
typedef struct { flux_error_t code; int done; } thread_err_ctx_t;

static void *thread_err_fn(void *arg) {
    thread_err_ctx_t *ctx = arg;
    flux_set_error(ctx->code, "thread error %d", (int)ctx->code);
    usleep(10000);   /* let the main thread check its own state */
    ctx->done = 1;
    return NULL;
}

static void test_errors_thread_isolation(void) {
    SUITE("errors.c — thread isolation");

    flux_clear_error();
    EXPECT_EQ(flux_last_error(), FLUX_OK);

    thread_err_ctx_t ctx = { .code = FLUX_ERR_TLS_HNDSHK, .done = 0 };
    pthread_t t;
    pthread_create(&t, NULL, thread_err_fn, &ctx);
    usleep(5000);

    /* Main thread's error must be unaffected by the child thread */
    EXPECT_EQ(flux_last_error(), FLUX_OK);

    pthread_join(t, NULL);
    EXPECT_EQ(ctx.done, 1);
}

/* ── Suite 3: bandwidth ───────────────────────────────────────────────────── */
static void test_bandwidth(void) {
    SUITE("bandwidth.c — token bucket");

    flux_bucket_t b;

    /* Unlimited: always succeeds */
    flux_bw_init(&b, 0);
    EXPECT_EQ(flux_bw_available(&b), (size_t)SIZE_MAX);
    uint32_t wait = 0;
    EXPECT_EQ(flux_bw_consume(&b, 1024 * 1024, &wait), 0);
    EXPECT_EQ(flux_bw_consume(&b, 1024 * 1024, &wait), 0);
    flux_bw_destroy(&b);

    /* Limited: 1 MB/s — bucket starts full at 2 MB burst */
    flux_bw_init(&b, 1024 * 1024);
    EXPECT(flux_bw_available(&b) >= (size_t)(1024 * 1024));

    /* Consume 1 MB — should succeed (within burst) */
    EXPECT_EQ(flux_bw_consume(&b, 1024 * 1024, &wait), 0);

    /* Consume 1 MB more — should succeed (burst is 2×rate) */
    EXPECT_EQ(flux_bw_consume(&b, 1024 * 1024, &wait), 0);

    /* Consume yet more — should throttle */
    int rc = flux_bw_consume(&b, 1024 * 1024, &wait);
    EXPECT_EQ(rc, -1);
    EXPECT(wait > 0);
    printf("  %s→%s  throttled: retry in %u ms\n", DIM, RESET, wait);

    /* Wait for refill and try again */
    usleep((useconds_t)wait * 1100);
    flux_bw_refill(&b);
    EXPECT_EQ(flux_bw_consume(&b, 512 * 1024, &wait), 0);

    /* Change rate at runtime */
    flux_bw_set_rate(&b, 512 * 1024);
    EXPECT_EQ(b.rate_bps, (uint64_t)(512 * 1024));

    flux_bw_destroy(&b);
}

/* ── Suite 4: checksum ────────────────────────────────────────────────────── */
static void test_checksum(void) {
    SUITE("checksum.c — SHA-256 / MD5");

    /* Known SHA-256 of "FluxDM" */
    const char *input = "FluxDM";
    /* echo -n "FluxDM" | sha256sum */
    const char *expected_sha256 =
        "dc35fcee242061c7b444071f54c34c5ab4baf04c34ed2f632f1ab285b765e3dd";
    /* echo -n "FluxDM" | md5sum */
    const char *expected_md5 = "340b39480de86141b76da70aa593dcf4";

    /* SHA-256 streaming */
    flux_cksum_ctx_t *ctx = flux_cksum_new(FLUX_CKSUM_SHA256);
    EXPECT(ctx != NULL);
    if (ctx) {
        EXPECT_EQ(flux_cksum_update(ctx, input, strlen(input)), 0);
        uint8_t digest[32]; size_t dlen = 0;
        EXPECT_EQ(flux_cksum_final(ctx, digest, &dlen), 0);
        EXPECT_EQ(dlen, (size_t)32);
        char hex[65];
        flux_cksum_hex(digest, dlen, hex);
        EXPECT_STR(hex, expected_sha256);

        /* Reuse after final */
        EXPECT_EQ(flux_cksum_update(ctx, input, strlen(input)), 0);
        EXPECT_EQ(flux_cksum_final(ctx, digest, &dlen), 0);
        flux_cksum_hex(digest, dlen, hex);
        EXPECT_STR(hex, expected_sha256);

        flux_cksum_free(ctx);
    }

    /* MD5 */
    ctx = flux_cksum_new(FLUX_CKSUM_MD5);
    EXPECT(ctx != NULL);
    if (ctx) {
        EXPECT_EQ(flux_cksum_update(ctx, input, strlen(input)), 0);
        uint8_t digest[16]; size_t dlen = 0;
        EXPECT_EQ(flux_cksum_final(ctx, digest, &dlen), 0);
        EXPECT_EQ(dlen, (size_t)16);
        char hex[33];
        flux_cksum_hex(digest, dlen, hex);
        EXPECT_STR(hex, expected_md5);
        flux_cksum_free(ctx);
    }

    /* File checksum */
    const char *tmpfile = "/tmp/fluxdm_cksum_test.bin";
    FILE *f = fopen(tmpfile, "wb");
    if (f) {
        fwrite(input, 1, strlen(input), f);
        fclose(f);
        uint8_t digest[32]; size_t dlen = 0;
        EXPECT_EQ(flux_cksum_file(tmpfile, FLUX_CKSUM_SHA256, digest, &dlen), 0);
        char hex[65]; flux_cksum_hex(digest, dlen, hex);
        EXPECT_STR(hex, expected_sha256);
        unlink(tmpfile);
    }

    /* Verify helper */
    ctx = flux_cksum_new(FLUX_CKSUM_SHA256);
    if (ctx) {
        flux_cksum_update(ctx, input, strlen(input));
        uint8_t expected_bytes[32];
        for (int i = 0; i < 32; i++) {
            unsigned int byte;
            sscanf(expected_sha256 + i * 2, "%02x", &byte);
            expected_bytes[i] = (uint8_t)byte;
        }
        EXPECT_EQ(flux_cksum_verify(ctx, expected_bytes, 32), 1);

        /* Wrong expected — should fail */
        flux_cksum_update(ctx, input, strlen(input));
        expected_bytes[0] ^= 0xFF;
        EXPECT_EQ(flux_cksum_verify(ctx, expected_bytes, 32), 0);
        flux_cksum_free(ctx);
    }
}

/* ── Suite 5: resume ──────────────────────────────────────────────────────── */
static void test_resume(void) {
    SUITE("resume.c — save/load round-trip");

    const char *part_path = "/tmp/fluxdm_test.fluxpart";
    unlink(part_path);

    flux_resume_t r_out = {0};
    r_out.hdr.magic        = FLUX_RESUME_MAGIC;
    r_out.hdr.version      = FLUX_RESUME_VER;
    r_out.hdr.download_id  = 42;
    r_out.hdr.num_segments = 4;
    r_out.hdr.total_size   = 1024 * 1024 * 100;  /* 100 MB */
    r_out.hdr.checksum_type = 2;  /* SHA256 */
    strncpy(r_out.url,  "https://example.com/bigfile.iso", FLUX_RESUME_MAX_URL - 1);
    strncpy(r_out.path, "/home/user/Downloads/bigfile.iso", FLUX_RESUME_MAX_URL - 1);

    for (uint32_t i = 0; i < 4; i++) {
        r_out.segs[i].range_start = i * (1024 * 1024 * 25);
        r_out.segs[i].range_end   = r_out.segs[i].range_start + (1024 * 1024 * 25) - 1;
        r_out.segs[i].written     = i * 1024 * 100;   /* varying progress */
        r_out.segs[i].status      = (i == 0) ? 1 : 0; /* segment 0 complete */
    }

    EXPECT_EQ(flux_resume_save(&r_out, part_path), 0);
    EXPECT_EQ(access(part_path, F_OK), 0);

    /* Load back */
    flux_resume_t r_in = {0};
    EXPECT_EQ(flux_resume_load(&r_in, part_path), 0);
    EXPECT_EQ((int)r_in.hdr.magic,       (int)FLUX_RESUME_MAGIC);
    EXPECT_EQ((int)r_in.hdr.version,     (int)FLUX_RESUME_VER);
    EXPECT_EQ((int)r_in.hdr.download_id, 42);
    EXPECT_EQ((int)r_in.hdr.num_segments, 4);
    EXPECT_EQ(r_in.hdr.total_size, (uint64_t)(1024 * 1024 * 100));
    EXPECT_STR(r_in.url,  r_out.url);
    EXPECT_STR(r_in.path, r_out.path);
    EXPECT_EQ((int)r_in.segs[0].status,  1);  /* complete */
    EXPECT_EQ((int)r_in.segs[1].status,  0);  /* in progress */
    EXPECT_EQ(r_in.segs[2].written, r_out.segs[2].written);
    EXPECT_EQ(r_in.segs[3].range_end, r_out.segs[3].range_end);

    /* Corrupt file detection */
    FILE *f = fopen(part_path, "r+b");
    if (f) { fseek(f, 0, SEEK_SET); fwrite("JUNK", 4, 1, f); fclose(f); }
    EXPECT_EQ(flux_resume_load(&r_in, part_path), -1);
    EXPECT_EQ(flux_last_error(), FLUX_ERR_DISK_READ);

    /* Missing file */
    unlink(part_path);
    EXPECT_EQ(flux_resume_load(&r_in, part_path), -1);

    /* Delete helper */
    flux_resume_save(&r_out, part_path);
    flux_resume_delete(part_path);
    EXPECT_EQ(access(part_path, F_OK), -1);

    /* Path helper */
    char ppath[512];
    flux_resume_path("/downloads/video.mp4", ppath, sizeof(ppath));
    EXPECT_STR(ppath, "/downloads/video.mp4.fluxpart");
}

/* ── Suite 5b: a URL without its password (http.c) ──────────────────────── */
static void test_http_url_redact(void) {
    SUITE("http.c — a URL without its user name and password");

    static const struct { const char *in, *out; } cases[] = {
        { "http://example.com/f.bin",                "http://example.com/f.bin" },
        { "http://user:hunter2@example.com/f.bin",   "http://example.com/f.bin" },
        { "http://user@example.com/f.bin",           "http://example.com/f.bin" },
        { "https://u:p%40ss@host:8443/a/b?x=1#frag", "https://host:8443/a/b?x=1#frag" },
        { "http://a@b@c/x",                          "http://c/x" },               /* the LAST '@' ends the user info */
        { "http://u:p@[::1]:80/x",                   "http://[::1]:80/x" },
        { "http://[::1]:80/x",                       "http://[::1]:80/x" },
        { "http://u:p@host",                         "http://host" },
        { "http://@host/f",                          "http://host/f" },
        { "http://host/dir@name/f",                  "http://host/dir@name/f" },   /* an '@' after the authority is not */
        { "http://host/f?mail=a@b",                  "http://host/f?mail=a@b" },
        { "http://host?mail=a@b",                    "http://host?mail=a@b" },
        { "http://host#a@b",                         "http://host#a@b" },
        { "alice:hunter2@host/x",                    "host/x" },                   /* no scheme at all */
        { "//alice:hunter2@host/x",                  "//host/x" },                 /* scheme-relative */
        { "/dir@name/f?a=b@c",                       "/dir@name/f?a=b@c" },        /* a path, not an authority */
        { "host/dir@name",                           "host/dir@name" },
        { "",                                        "" },
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        char out[256], again[256];
        size_t n = http_url_redact(cases[i].in, out, sizeof(out));
        EXPECT_STR(out, cases[i].out);
        http_url_redact(out, again, sizeof(again));
        EXPECT(n == strlen(cases[i].out) && strcmp(again, out) == 0);              /* length, and doing it twice */
    }

    char small[8];
    size_t n = http_url_redact("http://user:pw@example.com/long/path", small, sizeof(small));
    EXPECT_EQ(n, 7);
    EXPECT_STR(small, "http://");                                                  /* cut short, and still a string */

    char guard[4] = { 'x', 'x', 'x', 'x' };
    EXPECT_EQ(http_url_redact("http://a@b/", guard, 0), 0);
    EXPECT(guard[0] == 'x');                                                       /* no room: nothing written */

    /* An error about a URL names the URL, but not the password in it: the message goes back to the client, and from
     * there into logs and onto screens. */
    static const char *const broken[] = {
        "http://alice:hunter2@/x",              /* no host                  */
        "http://alice:hunter2@:99999/x",
        "http://alice:hunter2@host:abc/x",      /* non-numeric port         */
        "http://alice:hunter2@host:0/x",        /* port out of range        */
        "http://alice:hunter2@[::1/x",          /* unterminated IPv6        */
        "ftp://alice:hunter2@host/x",           /* unsupported scheme       */
        "alice:hunter2@host/x",                 /* no scheme                */
    };
    for (size_t i = 0; i < sizeof(broken) / sizeof(broken[0]); i++) {
        http_url_t u;
        EXPECT_EQ(http_url_parse(broken[i], &u), -1);
        const char *msg = flux_last_error_str();
        EXPECT(strstr(msg, "hunter2") == NULL && strstr(msg, "alice") == NULL);
        EXPECT(strstr(msg, "/x") != NULL);                                         /* and still says which URL */
    }
    {
        char longurl[FLUX_MAX_URL + 400];                                          /* too long, and the password first */
        snprintf(longurl, sizeof(longurl), "http://alice:hunter2@host/");
        memset(longurl + strlen(longurl), 'a', FLUX_MAX_URL + 300);
        longurl[strlen("http://alice:hunter2@host/") + FLUX_MAX_URL + 300] = '\0';
        http_url_t u;
        EXPECT_EQ(http_url_parse(longurl, &u), -1);
        EXPECT(strstr(flux_last_error_str(), "hunter2") == NULL);

        char longuser[600];                                                        /* credentials too long to keep */
        snprintf(longuser, sizeof(longuser), "http://");
        memset(longuser + 7, 'u', 400);
        snprintf(longuser + 407, sizeof(longuser) - 407, ":hunter2@host/x");
        EXPECT_EQ(http_url_parse(longuser, &u), -1);
        EXPECT(strstr(flux_last_error_str(), "hunter2") == NULL && strstr(flux_last_error_str(), "uuuu") == NULL);
    }
    {
        http_url_t base, next;                                                     /* a redirect with credentials */
        EXPECT_EQ(http_url_parse("http://example.com/a", &base), 0);
        EXPECT_EQ(http_url_resolve(&base, "ftp://alice:hunter2@other.example/x", &next), -1);
        EXPECT(strstr(flux_last_error_str(), "hunter2") == NULL && strstr(flux_last_error_str(), "alice") == NULL);
    }
}

/* ── Suite 5c: the resume file as a target ───────────────────────────────── */
/* The resume file sits next to the download, in a folder other accounts may be able to read or write, and it
 * names the URL. These tests set up what such a neighbour could. */
static void put(const char *path, const char *text) {
    FILE *f = fopen(path, "wb");
    if (f) { fputs(text, f); fclose(f); }
}

static int slurp(const char *path, char *out, size_t cap) {       /* the whole file, NUL-terminated; -1 if unreadable */
    FILE *f = fopen(path, "rb");
    if (!f) return -1;
    size_t n = fread(out, 1, cap - 1, f);
    fclose(f);
    out[n] = '\0';
    return (int)n;
}

static int has_text(const char *buf, size_t n, const char *needle) {
    size_t m = strlen(needle);
    for (size_t i = 0; i + m <= n; i++) if (memcmp(buf + i, needle, m) == 0) return 1;
    return 0;
}

static int perms_of(const char *path) {                           /* permission bits, without following a link */
    struct stat sb;
    return lstat(path, &sb) == 0 ? (int)(sb.st_mode & 07777) : -1;
}

static int is_regular(const char *path) {
    struct stat sb;
    return lstat(path, &sb) == 0 && S_ISREG(sb.st_mode);
}

static void make_record(flux_resume_t *r, const char *url) {
    memset(r, 0, sizeof(*r));
    r->hdr.magic        = FLUX_RESUME_MAGIC;
    r->hdr.version      = FLUX_RESUME_VER;
    r->hdr.download_id  = 7;
    r->hdr.num_segments = 1;
    r->hdr.total_size   = 1000;
    r->segs[0].range_end = 999;
    r->segs[0].written   = 100;
    snprintf(r->url,  sizeof(r->url),  "%s", url);
    snprintf(r->path, sizeof(r->path), "/data/f.bin");
}

static void test_resume_files(void) {
    SUITE("resume.c — a file other accounts can see, in a folder they may write to");

    char dir[] = "/tmp/fluxdm_resume_XXXXXX";
    if (!mkdtemp(dir)) { printf("  %s✘%s  mkdtemp failed\n", RED, RESET); g_fail++; return; }
    mode_t old_umask = umask(0);                       /* the mode we ask for must hold whatever the umask says */

    char part[256], tmp[272], victim[256], gone[256], real[256], via[256], fifo[256], folder[256];
    snprintf(part,   sizeof(part),   "%s/dl.fluxpart", dir);
    snprintf(tmp,    sizeof(tmp),    "%s.tmp", part);
    snprintf(victim, sizeof(victim), "%s/victim", dir);
    snprintf(gone,   sizeof(gone),   "%s/nowhere", dir);
    snprintf(real,   sizeof(real),   "%s/real.fluxpart", dir);
    snprintf(via,    sizeof(via),    "%s/via.fluxpart", dir);
    snprintf(fifo,   sizeof(fifo),   "%s/fifo.fluxpart", dir);
    snprintf(folder, sizeof(folder), "%s/folder.fluxpart", dir);

    char buf[16384];
    flux_resume_t r, back;

    /* The password stays out of the file, and so does the user name; the rest of the URL is kept. */
    make_record(&r, "http://alice:hunter2@example.com/big.iso?sig=abc");
    EXPECT_EQ(flux_resume_save(&r, part), 0);
    int n = slurp(part, buf, sizeof(buf));
    EXPECT(n > 0);
    EXPECT(!has_text(buf, (size_t)n, "hunter2"));
    EXPECT(!has_text(buf, (size_t)n, "alice"));
    EXPECT(has_text(buf, (size_t)n, "http://example.com/big.iso?sig=abc"));
    EXPECT_EQ(flux_resume_load(&back, part), 0);
    EXPECT_STR(back.url, "http://example.com/big.iso?sig=abc");
    EXPECT_STR(r.url,    "http://alice:hunter2@example.com/big.iso?sig=abc");      /* the caller's record is not changed */

    /* Only its owner can read it, whatever the umask. */
    EXPECT_EQ(perms_of(part), 0600);
    unlink(part);
    put(part, "left by an older version");
    chmod(part, 0644);
    EXPECT_EQ(flux_resume_save(&r, part), 0);
    EXPECT_EQ(perms_of(part), 0600);                                                /* an open one is closed again */

    /* A link where the temporary file goes must not be followed: its target is left alone, and the save works. */
    put(victim, "VICTIM");
    unlink(tmp);
    EXPECT_EQ(symlink(victim, tmp), 0);
    EXPECT_EQ(flux_resume_save(&r, part), 0);
    slurp(victim, buf, sizeof(buf));
    EXPECT_STR(buf, "VICTIM");
    EXPECT(is_regular(part));
    unlink(tmp);

    unlink(gone);
    EXPECT_EQ(symlink(gone, tmp), 0);                                               /* a link to nothing: not created */
    EXPECT_EQ(flux_resume_save(&r, part), 0);
    EXPECT_EQ(access(gone, F_OK), -1);
    unlink(tmp);

    /* A temporary file left by a crash is replaced; a folder in its way is an error, not a hang. */
    put(tmp, "left by a crash");
    EXPECT_EQ(flux_resume_save(&r, part), 0);
    EXPECT_EQ(access(tmp, F_OK), -1);                                               /* renamed into place */
    EXPECT_EQ(mkdir(tmp, 0700), 0);
    EXPECT_EQ(flux_resume_save(&r, part), -1);
    EXPECT_EQ(flux_last_error(), FLUX_ERR_SYS);
    rmdir(tmp);

    /* A link where the resume file goes is replaced, not written through. */
    unlink(part);
    put(victim, "VICTIM");
    EXPECT_EQ(symlink(victim, part), 0);
    EXPECT_EQ(flux_resume_save(&r, part), 0);
    slurp(victim, buf, sizeof(buf));
    EXPECT_STR(buf, "VICTIM");
    EXPECT(is_regular(part));

    /* Loading: a link, a FIFO and a folder are not resume files. A FIFO nobody writes to would block an ordinary
     * open for ever, so a watchdog ends the test if it does. */
    EXPECT_EQ(flux_resume_save(&r, real), 0);
    EXPECT_EQ(flux_resume_load(&back, real), 0);
    EXPECT_EQ(symlink(real, via), 0);
    EXPECT_EQ(flux_resume_load(&back, via), -1);
    EXPECT_EQ((int)back.hdr.magic, 0);                                              /* and nothing of it was kept */
    EXPECT_EQ(mkfifo(fifo, 0600), 0);
    printf("  %s·%s  (a 10 s watchdog ends the run if loading a FIFO blocks)\n", DIM, RESET);
    alarm(10);
    EXPECT_EQ(flux_resume_load(&back, fifo), -1);
    alarm(0);
    EXPECT_EQ(mkdir(folder, 0700), 0);
    EXPECT_EQ(flux_resume_load(&back, folder), -1);

    /* A path too long for the temporary name is refused, not cut short. */
    char *far = malloc(5000);
    if (far) {
        memset(far, 'a', 4999);
        far[0] = '/';
        far[4999] = '\0';
        EXPECT_EQ(flux_resume_save(&r, far), -1);
        free(far);
    }

    rmdir(folder); unlink(fifo); unlink(via); unlink(real); unlink(part); unlink(tmp); unlink(victim);
    rmdir(dir);
    umask(old_umask);
}

/* ── Suite 6: HTTP URL parser ─────────────────────────────────────────────── */
static void test_http_url_parse(void) {
    SUITE("http.c — URL parser");

    http_url_t u;

    /* Plain HTTP */
    EXPECT_EQ(http_url_parse("http://example.com/path/to/file.zip", &u), 0);
    EXPECT_STR(u.scheme, "http");
    EXPECT_STR(u.host,   "example.com");
    EXPECT_EQ(u.port,    80);
    EXPECT_STR(u.path,   "/path/to/file.zip");

    /* HTTPS with port */
    EXPECT_EQ(http_url_parse("https://files.server.net:8443/dl/a.tar.gz", &u), 0);
    EXPECT_STR(u.scheme, "https");
    EXPECT_STR(u.host,   "files.server.net");
    EXPECT_EQ(u.port,    8443);
    EXPECT_STR(u.path,   "/dl/a.tar.gz");

    /* No path (root) */
    EXPECT_EQ(http_url_parse("https://example.com", &u), 0);
    EXPECT_STR(u.path, "/");

    /* Query string preserved in path */
    EXPECT_EQ(http_url_parse("http://cdn.host.io/file?token=abc&exp=123", &u), 0);
    EXPECT(strstr(u.path, "?token=abc") != NULL);

    /* Default HTTPS port */
    EXPECT_EQ(http_url_parse("https://secure.host.com/file", &u), 0);
    EXPECT_EQ(u.port, 443);

    /* Invalid — no scheme */
    EXPECT_EQ(http_url_parse("example.com/file", &u), -1);
    EXPECT_EQ(flux_last_error(), FLUX_ERR_HTTP_PARSE);
}

/* ── Suite 7: HTTP header parser ──────────────────────────────────────────── */
static void test_http_headers(void) {
    SUITE("http.c — header parser");

    /* We test parse_headers_buf indirectly via flux_http_parse_head_response.
     * Build a fake connection with a buffered HTTP response. */

    const char *resp_200 =
        "HTTP/1.1 200 OK\r\n"
        "Content-Length: 52428800\r\n"
        "Accept-Ranges: bytes\r\n"
        "Content-Type: application/octet-stream\r\n"
        "Connection: keep-alive\r\n"
        "ETag: \"abc123\"\r\n"
        "\r\n";

    /* Manually fill a connection's ring buffer */
    flux_conn_t conn = {0};
    conn.rbuf     = malloc(512 * 1024);
    conn.rbuf_cap = 512 * 1024;
    size_t rlen   = strlen(resp_200);
    memcpy(conn.rbuf, resp_200, rlen);
    conn.rbuf_end = rlen;

    http_response_t r = {0};
    EXPECT_EQ(flux_http_parse_head_response(&conn, &r), 1);
    EXPECT_EQ(r.status, 200);
    EXPECT_EQ(r.content_length, (uint64_t)(52428800));
    EXPECT_EQ(r.accept_ranges,  1);
    EXPECT_EQ(r.keepalive,      1);
    EXPECT_STR(r.content_type, "application/octet-stream");
    EXPECT_STR(r.etag, "\"abc123\"");

    /* 206 Partial Content */
    const char *resp_206 =
        "HTTP/1.1 206 Partial Content\r\n"
        "Content-Range: bytes 0-26214399/52428800\r\n"
        "Content-Length: 26214400\r\n"
        "Connection: keep-alive\r\n"
        "\r\n";

    memcpy(conn.rbuf, resp_206, strlen(resp_206));
    conn.rbuf_start = 0;
    conn.rbuf_end   = strlen(resp_206);
    memset(&r, 0, sizeof(r));

    EXPECT_EQ(flux_http_parse_head_response(&conn, &r), 1);
    EXPECT_EQ(r.status, 206);
    EXPECT_EQ(r.content_range_start, (uint64_t)0);
    EXPECT_EQ(r.content_range_end,   (uint64_t)26214399);
    EXPECT_EQ(r.content_range_total, (uint64_t)52428800);

    /* 404 */
    const char *resp_404 =
        "HTTP/1.1 404 Not Found\r\n"
        "Content-Length: 0\r\n"
        "\r\n";
    memcpy(conn.rbuf, resp_404, strlen(resp_404));
    conn.rbuf_start = 0;
    conn.rbuf_end   = strlen(resp_404);
    memset(&r, 0, sizeof(r));
    EXPECT_EQ(flux_http_parse_head_response(&conn, &r), 1);
    EXPECT_EQ(r.status, 404);
    EXPECT_EQ(http_status_to_flux_error(404), FLUX_ERR_NOT_FOUND_);

    /* Incomplete headers — should return 0 */
    const char *partial = "HTTP/1.1 200 OK\r\nContent-Length: 100\r\n";
    memcpy(conn.rbuf, partial, strlen(partial));
    conn.rbuf_start = 0;
    conn.rbuf_end   = strlen(partial);
    memset(&r, 0, sizeof(r));
    EXPECT_EQ(flux_http_parse_head_response(&conn, &r), 0);

    free(conn.rbuf);
}

/* ── Summary ──────────────────────────────────────────────────────────────── */
/* ── Suite 8: hostgate — per-host connection governor ─────────────────────── */
#define T0 1000000ull                       /* an arbitrary "now" (ms) */

#define GATE_STATS(host, port, lim, act) \
    do { (lim) = 0xFFFFu; (act) = 0xFFFFu; flux_gate_stats((host), (port), &(lim), &(act)); } while (0)

static void test_hostgate_slots(void) {
    SUITE("hostgate.c — slots");
    flux_gate_reset();

    flux_hostgate_t *g = NULL;
    uint32_t wait = 99, limit, active;

    EXPECT_EQ(flux_gate_stats("a.example", 80, &limit, &active), -1);          /* unknown until first use */
    EXPECT_EQ(flux_gate_acquire("a.example", 80, T0, &g, &wait), 1);
    EXPECT(g != NULL);
    EXPECT_EQ(wait, 0);
    GATE_STATS("a.example", 80, limit, active);
    EXPECT_EQ(limit, HOSTGATE_OPEN);
    EXPECT_EQ(active, 1);

    flux_gate_release(g);
    GATE_STATS("a.example", 80, limit, active);
    EXPECT_EQ(active, 0);
    flux_gate_release(g);                                                       /* over-release is harmless */
    flux_gate_release(NULL);                                                    /* so is NULL */
    GATE_STATS("a.example", 80, limit, active);
    EXPECT_EQ(active, 0);

    /* host names are case-insensitive; the port is part of the identity */
    flux_gate_reset();
    flux_hostgate_t *g1 = NULL, *g2 = NULL, *g3 = NULL, *g4 = NULL;
    EXPECT_EQ(flux_gate_acquire("Example.COM", 443, T0, &g1, &wait), 1);
    EXPECT_EQ(flux_gate_acquire("example.com", 443, T0, &g2, &wait), 1);
    EXPECT(g1 == g2);
    EXPECT_EQ(flux_gate_acquire("example.com", 80, T0, &g3, &wait), 1);
    EXPECT(g3 != g1);
    EXPECT_EQ(flux_gate_acquire("other.example", 443, T0, &g4, &wait), 1);
    EXPECT(g4 != g1 && g4 != g3);
    GATE_STATS("example.com", 443, limit, active);
    EXPECT_EQ(active, 2);

    /* a host that has not complained may use every slot of the open allowance */
    flux_gate_reset();
    unsigned granted = 0;
    for (unsigned i = 0; i < HOSTGATE_OPEN; i++)
        granted += (unsigned)flux_gate_acquire("busy.example", 80, T0, &g, &wait);
    EXPECT_EQ(granted, HOSTGATE_OPEN);
    EXPECT_EQ(flux_gate_acquire("busy.example", 80, T0, &g, &wait), 0);
    EXPECT(g == NULL);
    EXPECT_EQ(wait, HOSTGATE_POLL_MS);                                          /* ask again soon */

    /* hold() counts a connection that already exists, even over the allowance */
    flux_gate_reset();
    flux_hostgate_t *slot[4];
    for (int i = 0; i < 4; i++) flux_gate_acquire("h.example", 80, T0, &slot[i], &wait);
    flux_gate_throttled(slot[3], T0, 0);                                        /* allowance becomes 3 */
    flux_gate_release(slot[3]);
    flux_hostgate_t *held = NULL;
    flux_gate_hold("h.example", 80, T0 + 1, &held);
    EXPECT(held == slot[0]);
    GATE_STATS("h.example", 80, limit, active);
    EXPECT_EQ(limit, 3);
    EXPECT_EQ(active, 4);                                                       /* over the allowance, but counted */
    flux_gate_release(held);
    GATE_STATS("h.example", 80, limit, active);
    EXPECT_EQ(active, 3);
}

static void test_hostgate_refusals(void) {
    SUITE("hostgate.c — a refusal lowers the allowance");
    flux_gate_reset();

    /* Three downloads with eight segments each: 24 connections at once. The
     * server takes 8 and refuses 16; every refused segment reports it and gives
     * its slot back. The allowance ends exactly where the server's tolerance is. */
    flux_hostgate_t *s[24];
    uint32_t wait, limit, active;
    unsigned granted = 0;
    for (int i = 0; i < 24; i++) granted += (unsigned)flux_gate_acquire("h.example", 443, T0, &s[i], &wait);
    EXPECT_EQ(granted, 24);

    uint32_t first = flux_gate_throttled(s[8], T0 + 50, 0);
    flux_gate_release(s[8]);
    EXPECT_EQ(first, 23);                                                       /* 23 others coexisted with it */
    uint32_t last = 0;
    for (int i = 9; i < 24; i++) {
        uint32_t lowered = flux_gate_throttled(s[i], T0 + 50, 0);
        if (lowered) last = lowered;
        flux_gate_release(s[i]);
    }
    GATE_STATS("h.example", 443, limit, active);
    EXPECT_EQ(last, 8);
    EXPECT_EQ(limit, 8);
    EXPECT_EQ(active, 8);

    /* the refused segments come back: no slot until one of the eight finishes */
    flux_hostgate_t *g = NULL;
    EXPECT_EQ(flux_gate_acquire("h.example", 443, T0 + 1000, &g, &wait), 0);
    EXPECT_EQ(wait, HOSTGATE_POLL_MS);
    flux_gate_release(s[0]);
    EXPECT_EQ(flux_gate_acquire("h.example", 443, T0 + 1100, &g, &wait), 1);
    EXPECT(g != NULL);

    /* refused again, now with 7 others open: the allowance follows it down... */
    EXPECT_EQ(flux_gate_throttled(g, T0 + 1100, 0), 7);
    /* ...and a refusal that tells us nothing new reports nothing */
    EXPECT_EQ(flux_gate_throttled(s[1], T0 + 1100, 0), 0);

    /* the floor is one connection: a host is never starved completely */
    flux_gate_reset();
    flux_hostgate_t *only = NULL;
    flux_gate_acquire("slow.example", 80, T0, &only, &wait);
    EXPECT_EQ(flux_gate_throttled(only, T0, 0), 1);
    GATE_STATS("slow.example", 80, limit, active);
    EXPECT_EQ(limit, HOSTGATE_MIN);
    EXPECT_EQ(flux_gate_throttled(only, T0 + 10, 0), 0);                        /* already at the floor */
    GATE_STATS("slow.example", 80, limit, active);
    EXPECT_EQ(limit, HOSTGATE_MIN);

    /* a request without a slot (the probe) is judged against the connections that are open */
    flux_gate_reset();
    flux_hostgate_t *t[5];
    for (int i = 0; i < 5; i++) flux_gate_acquire("p.example", 80, T0, &t[i], &wait);
    EXPECT_EQ(flux_gate_note_refusal("p.example", 80, T0 + 5, 0), 5);
    GATE_STATS("p.example", 80, limit, active);
    EXPECT_EQ(limit, 5);
    EXPECT_EQ(flux_gate_throttled(NULL, T0, 0), 0);                             /* an untracked connection */
}

static void test_hostgate_pause_and_pacing(void) {
    SUITE("hostgate.c — Retry-After and pacing");
    flux_gate_reset();

    flux_hostgate_t *g = NULL;
    uint32_t wait = 0;

    /* Retry-After pauses the whole host, for everybody */
    flux_gate_acquire("r.example", 80, T0, &g, &wait);
    flux_gate_throttled(g, T0, 5000);
    flux_gate_release(g);
    EXPECT_EQ(flux_gate_pause_ms("r.example", 80, T0 + 1000), 4000);
    EXPECT_EQ(flux_gate_acquire("r.example", 80, T0 + 1000, &g, &wait), 0);
    EXPECT(g == NULL);
    EXPECT_EQ(wait, 4000);
    EXPECT_EQ(flux_gate_pause_ms("r.example", 80, T0 + 5000), 0);
    EXPECT_EQ(flux_gate_pause_ms("unknown.example", 80, T0), 0);

    /* a shorter Retry-After never shortens a pause that is already running */
    flux_hostgate_t *g2 = NULL;
    flux_gate_hold("r.example", 80, T0 + 100, &g2);
    flux_gate_throttled(g2, T0 + 100, 1000);
    flux_gate_release(g2);
    EXPECT_EQ(flux_gate_pause_ms("r.example", 80, T0 + 1000), 4000);

    /* while the host is unhappy, new connections are spaced out */
    flux_gate_reset();
    flux_hostgate_t *sl[4];
    for (int i = 0; i < 4; i++) flux_gate_acquire("g.example", 80, T0, &sl[i], &wait);
    flux_gate_throttled(sl[3], T0, 0);                                          /* allowance 3 */
    flux_gate_release(sl[3]);
    flux_gate_release(sl[2]);                                                   /* 2 open, room for one */
    EXPECT_EQ(flux_gate_acquire("g.example", 80, T0 + 10, &g, &wait), 1);
    flux_gate_release(g);
    EXPECT_EQ(flux_gate_acquire("g.example", 80, T0 + 20, &g, &wait), 0);
    EXPECT_EQ(wait, HOSTGATE_GAP_MS - 10);
    EXPECT_EQ(flux_gate_acquire("g.example", 80, T0 + 10 + HOSTGATE_GAP_MS, &g, &wait), 1);
}

static void test_hostgate_recovery(void) {
    SUITE("hostgate.c — the allowance recovers");
    flux_gate_reset();

    flux_hostgate_t *sl[4], *g = NULL;
    uint32_t wait, limit, active;
    for (int i = 0; i < 4; i++) flux_gate_acquire("c.example", 80, T0, &sl[i], &wait);
    flux_gate_throttled(sl[3], T0, 0);                                          /* allowance 3, three open */
    flux_gate_release(sl[3]);

    /* nothing grows while the host is unhappy... */
    EXPECT_EQ(flux_gate_acquire("c.example", 80, T0 + HOSTGATE_CALM_MS - 1, &g, &wait), 0);
    GATE_STATS("c.example", 80, limit, active);
    EXPECT_EQ(limit, 3);

    /* ...after a calm stretch, somebody waiting earns one more connection, then one per interval */
    uint64_t t = T0 + HOSTGATE_CALM_MS + HOSTGATE_RAISE_MS;
    EXPECT_EQ(flux_gate_acquire("c.example", 80, t, &g, &wait), 1);
    GATE_STATS("c.example", 80, limit, active);
    EXPECT_EQ(limit, 4);
    EXPECT_EQ(active, 4);
    EXPECT_EQ(flux_gate_acquire("c.example", 80, t + 1, &g, &wait), 0);         /* not again so soon */
    EXPECT_EQ(flux_gate_acquire("c.example", 80, t + HOSTGATE_RAISE_MS, &g, &wait), 1);
    GATE_STATS("c.example", 80, limit, active);
    EXPECT_EQ(limit, 5);

    /* growth stops at the open allowance */
    flux_gate_reset();
    flux_hostgate_t *one = NULL;
    flux_gate_acquire("d.example", 80, T0, &one, &wait);
    flux_gate_throttled(one, T0, 0);                                            /* allowance 1 */
    uint64_t now = T0;
    for (int i = 0; i < 300; i++) {
        now += HOSTGATE_CALM_MS + HOSTGATE_RAISE_MS;
        flux_gate_acquire("d.example", 80, now, &g, &wait);
    }
    GATE_STATS("d.example", 80, limit, active);
    EXPECT_EQ(limit, HOSTGATE_OPEN);

    /* an idle host's complaints are forgotten in the end */
    flux_gate_reset();
    for (int i = 0; i < 4; i++) flux_gate_acquire("f.example", 80, T0, &sl[i], &wait);
    flux_gate_throttled(sl[3], T0, 60000);
    for (int i = 0; i < 4; i++) flux_gate_release(sl[i]);
    GATE_STATS("f.example", 80, limit, active);
    EXPECT_EQ(limit, 3);
    EXPECT_EQ(flux_gate_acquire("f.example", 80, T0 + HOSTGATE_FORGET_MS - 1, &g, &wait), 1);
    GATE_STATS("f.example", 80, limit, active);
    EXPECT_EQ(limit, 3);
    flux_gate_release(g);
    EXPECT_EQ(flux_gate_acquire("f.example", 80, T0 + HOSTGATE_FORGET_MS, &g, &wait), 1);
    GATE_STATS("f.example", 80, limit, active);
    EXPECT_EQ(limit, HOSTGATE_OPEN);
    EXPECT_EQ(flux_gate_pause_ms("f.example", 80, T0 + HOSTGATE_FORGET_MS), 0);
}

static void test_hostgate_table(void) {
    SUITE("hostgate.c — a full table");
    flux_gate_reset();

    flux_hostgate_t *held[64], *g = NULL;
    uint32_t wait, limit, active;
    char host[32];
    unsigned granted = 0;
    for (int i = 0; i < 64; i++) {
        snprintf(host, sizeof(host), "h%d.example", i);
        granted += (unsigned)flux_gate_acquire(host, 80, T0 + (uint64_t)i, &held[i], &wait);
    }
    EXPECT_EQ(granted, 64);

    /* every row busy: the 65th host is simply not tracked (no gating, no failure) */
    EXPECT_EQ(flux_gate_acquire("overflow.example", 80, T0 + 100, &g, &wait), 1);
    EXPECT(g == NULL);
    EXPECT_EQ(flux_gate_stats("overflow.example", 80, &limit, &active), -1);
    flux_gate_release(g);

    /* an idle row is recycled — the stalest one first */
    flux_gate_release(held[9]);
    flux_gate_release(held[5]);
    EXPECT_EQ(flux_gate_acquire("new.example", 80, T0 + 200, &g, &wait), 1);
    EXPECT(g != NULL);
    EXPECT_EQ(flux_gate_stats("h5.example", 80, &limit, &active), -1);
    EXPECT_EQ(flux_gate_stats("h9.example", 80, &limit, &active), 0);
    EXPECT_EQ(flux_gate_stats("h0.example", 80, &limit, &active), 0);           /* busy rows are never evicted */
}

static void test_hostgate_policy(void) {
    SUITE("hostgate.c — back-off and patience");

    /* 1 s, 2 s, 4 s, 8 s, 16 s, then 30 s — each within its +-12% jitter */
    unsigned base[] = { 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000 };
    int in_range = 1;
    for (unsigned n = 0; n < 8; n++)
        for (uint32_t salt = 0; salt < 64; salt++) {
            uint32_t ms = flux_gate_backoff_ms(n, salt);
            if (ms < base[n] * 88u / 100u || ms > base[n] * 112u / 100u) in_range = 0;
        }
    EXPECT(in_range);
    EXPECT(flux_gate_backoff_ms(1000000u, 3) <= 33600u);

    /* siblings do not all come back at the same instant */
    uint32_t distinct = 0, seen[64];
    for (uint32_t salt = 0; salt < 64; salt++) {
        uint32_t ms = flux_gate_backoff_ms(2, salt);
        int dup = 0;
        for (uint32_t i = 0; i < distinct; i++) if (seen[i] == ms) dup = 1;
        if (!dup) seen[distinct++] = ms;
    }
    EXPECT(distinct >= 8);

    EXPECT_EQ(flux_gate_patience_ms(), HOSTGATE_PATIENCE_MS);
    flux_gate_set_patience_ms(2500);
    EXPECT_EQ(flux_gate_patience_ms(), 2500);
    flux_gate_set_patience_ms(HOSTGATE_PATIENCE_MS);
}

static void test_hostgate_patience(void) {
    SUITE("hostgate.c — patience is the host's silence, not the queue");
    flux_gate_reset();

    flux_hostgate_t *g = NULL;
    uint32_t wait = 0, limit, active;

    /* A host that has never served us: the wait is simply the age of the run of refusals. */
    EXPECT_EQ(flux_gate_waited_ms("w.example", 80, T0, T0 + 7000), 7000);               /* not even tracked */
    EXPECT_EQ(flux_gate_stats("w.example", 80, &limit, &active), -1);                   /* ...and asking did not track it */
    flux_gate_acquire("w.example", 80, T0, &g, &wait);
    EXPECT_EQ(flux_gate_waited_ms("w.example", 80, T0, T0 + 7000), 7000);

    /* One that fed a connection of ours a moment ago is not ignoring us: only the silence since counts. */
    flux_gate_served(g, T0 + 6500);
    EXPECT_EQ(flux_gate_waited_ms("w.example", 80, T0, T0 + 7000), 500);
    /* ...unless the run of refusals began even later than that. */
    EXPECT_EQ(flux_gate_waited_ms("w.example", 80, T0 + 6800, T0 + 7000), 200);

    /* As long as the host keeps feeding us the patience never runs out. */
    for (uint64_t t = T0 + 7000; t <= T0 + 600000; t += 1000) flux_gate_served(g, t);
    EXPECT(flux_gate_waited_ms("w.example", 80, T0, T0 + 600500) <= 500u);

    /* A stamp from a clock reading later than ours cannot produce a negative (huge) wait. */
    flux_gate_served(g, T0 + 800000);
    EXPECT_EQ(flux_gate_waited_ms("w.example", 80, T0, T0 + 700000), 0);

    /* The stamp outlives the connection that made it: silence is counted from the last bytes. */
    flux_gate_served(g, T0 + 900000);
    flux_gate_release(g);
    EXPECT_EQ(flux_gate_waited_ms("w.example", 80, T0, T0 + 903000), 3000);

    /* Another server, or the same name on another port, shares none of it. */
    EXPECT_EQ(flux_gate_waited_ms("other.example", 80, T0, T0 + 5000), 5000);
    EXPECT_EQ(flux_gate_waited_ms("w.example", 443, T0, T0 + 5000), 5000);
    EXPECT_EQ(flux_gate_waited_ms("W.EXAMPLE", 80, T0, T0 + 903000), 3000);             /* host names are case-blind */

    flux_gate_served(NULL, T0);                                                         /* an untracked host: ignored */
}

/* The part of the gate's news that says where the allowance came to rest. */
static uint32_t news_settled(const char *host, uint16_t port, uint64_t now) {
    return flux_gate_news(host, port, now).settled;
}

static void test_hostgate_news(void) {
    SUITE("hostgate.c — each piece of news is told once");
    flux_gate_reset();

    flux_hostgate_t *s[24], *g = NULL;
    uint32_t wait = 0, limit, active;
    flux_gate_news_t n;

    for (int i = 0; i < 24; i++) flux_gate_acquire("n.example", 443, T0, &s[i], &wait);
    n = flux_gate_news("n.example", 443, T0 + 10000);                                   /* nobody has complained */
    EXPECT_EQ(n.complaint, 0);
    EXPECT_EQ(n.settled, 0);
    n = flux_gate_news("nobody.example", 80, T0);
    EXPECT(n.complaint == 0 && n.settled == 0);
    EXPECT_EQ(flux_gate_stats("nobody.example", 80, &limit, &active), -1);              /* asking tracks nothing */

    /* The host's first refusal is news at once — and only the first caller to ask hears it. */
    EXPECT_EQ(flux_gate_throttled(s[23], T0 + 100, 0), 23);
    flux_gate_release(s[23]);
    n = flux_gate_news("n.example", 443, T0 + 100);
    EXPECT_EQ(n.complaint, 1);
    EXPECT_EQ(n.settled, 0);                                                            /* ...the allowance is still moving */
    EXPECT_EQ(flux_gate_news("n.example", 443, T0 + 100).complaint, 0);                 /* told once */

    /* A wave: all but two of the 24 segments are refused one after the other, the allowance dropping
     * with each (the way a Hetzner speed-test server answered 3 downloads x 8 segments). */
    uint64_t last = T0 + 100;
    for (int i = 22; i >= 2; i--) {
        last = T0 + 100 + (uint64_t)(23 - i) * 50;
        EXPECT(flux_gate_throttled(s[i], last, 0) != 0);
        flux_gate_release(s[i]);
        n = flux_gate_news("n.example", 443, last);
        EXPECT(n.complaint == 0 && n.settled == 0);                                     /* a wave is not a new complaint */
    }
    GATE_STATS("n.example", 443, limit, active);
    EXPECT_EQ(limit, 2);

    EXPECT_EQ(news_settled("n.example", 443, last + HOSTGATE_SETTLE_MS - 1), 0);        /* quiet, but not for long enough */
    EXPECT_EQ(news_settled("n.example", 443, last + HOSTGATE_SETTLE_MS), 2);            /* settled: one line... */
    EXPECT_EQ(news_settled("n.example", 443, last + HOSTGATE_SETTLE_MS + 1), 0);        /* ...and only one */

    /* The allowance creeps up to 3: nothing was cut, so nobody is told. A probe that is refused while
     * the host sits at its allowance cuts nothing either. Then the host rejects a third connection and
     * the allowance falls back to 2: the number the user already knows. */
    uint64_t t = last + HOSTGATE_CALM_MS + HOSTGATE_RAISE_MS;
    EXPECT_EQ(flux_gate_acquire("n.example", 443, t, &g, &wait), 1);
    GATE_STATS("n.example", 443, limit, active);
    EXPECT_EQ(limit, 3);
    n = flux_gate_news("n.example", 443, t + 1);
    EXPECT(n.complaint == 0 && n.settled == 0);
    EXPECT_EQ(flux_gate_note_refusal("n.example", 443, t + 10, 0), 0);
    n = flux_gate_news("n.example", 443, t + 10 + HOSTGATE_SETTLE_MS);
    EXPECT(n.complaint == 0 && n.settled == 0);
    EXPECT_EQ(flux_gate_throttled(g, t + 50, 0), 2);
    flux_gate_release(g);
    n = flux_gate_news("n.example", 443, t + 50 + HOSTGATE_SETTLE_MS);
    EXPECT(n.complaint == 0 && n.settled == 0);                                         /* not a new complaint, not a new number */
    GATE_STATS("n.example", 443, limit, active);
    EXPECT_EQ(limit, 2);

    /* A deeper cut is news again — whenever somebody next looks. */
    EXPECT_EQ(flux_gate_throttled(s[1], t + 100, 0), 1);
    EXPECT_EQ(news_settled("n.example", 443, t + 100 + HOSTGATE_SETTLE_MS - 1), 0);
    EXPECT_EQ(news_settled("n.example", 443, t + 100 + 60000), 1);
    EXPECT_EQ(news_settled("n.example", 443, t + 100 + 60001), 0);

    /* A refusal that cuts nothing (already at the floor) is not news. */
    EXPECT_EQ(flux_gate_throttled(s[0], t + 70000, 0), 0);
    n = flux_gate_news("n.example", 443, t + 90000);
    EXPECT(n.complaint == 0 && n.settled == 0);
    flux_gate_release(s[0]);
    flux_gate_release(s[1]);

    /* A host that was forgotten starts a new story: the complaint and the same number are news again. */
    flux_hostgate_t *a = NULL, *b = NULL;
    uint64_t tf = t + 70000 + HOSTGATE_FORGET_MS;
    EXPECT_EQ(flux_gate_acquire("n.example", 443, tf, &a, &wait), 1);
    GATE_STATS("n.example", 443, limit, active);
    EXPECT_EQ(limit, HOSTGATE_OPEN);                                                    /* forgotten */
    EXPECT_EQ(flux_gate_acquire("n.example", 443, tf + 10, &b, &wait), 1);
    EXPECT_EQ(flux_gate_throttled(b, tf + 20, 0), 1);
    n = flux_gate_news("n.example", 443, tf + 20);
    EXPECT_EQ(n.complaint, 1);
    EXPECT_EQ(news_settled("n.example", 443, tf + 20 + HOSTGATE_SETTLE_MS), 1);
    flux_gate_release(a);
    flux_gate_release(b);

    /* The probe's refusals (it holds no slot) count the same way. */
    flux_gate_reset();
    flux_hostgate_t *c1 = NULL, *c2 = NULL, *c3 = NULL;
    flux_gate_acquire("p.example", 80, T0, &c1, &wait);
    flux_gate_acquire("p.example", 80, T0, &c2, &wait);
    flux_gate_acquire("p.example", 80, T0, &c3, &wait);
    EXPECT_EQ(flux_gate_note_refusal("p.example", 80, T0 + 10, 0), 3);
    EXPECT_EQ(flux_gate_news("p.example", 80, T0 + 10).complaint, 1);
    EXPECT_EQ(news_settled("p.example", 80, T0 + 10 + HOSTGATE_SETTLE_MS), 3);
    flux_gate_release(c1);
    flux_gate_release(c2);
    flux_gate_release(c3);
}

#define GATE_THREADS 8
#define GATE_ROUNDS  20000

typedef struct { int id; int with_refusals; long granted; } gate_job_t;

static void *gate_thread(void *arg) {
    gate_job_t *job = arg;
    for (int i = 0; i < GATE_ROUNDS; i++) {
        flux_hostgate_t *g = NULL;
        uint32_t wait;
        if (flux_gate_acquire("race.example", 80, T0 + (uint64_t)i, &g, &wait)) {
            job->granted++;
            flux_gate_served(g, T0 + (uint64_t)i);                      /* lock-free, from every thread at once */
            if (job->with_refusals && (i % 37) == job->id) flux_gate_throttled(g, T0 + (uint64_t)i, 0);
            flux_gate_release(g);
        }
        if ((i % 11) == job->id) {
            (void)flux_gate_waited_ms("race.example", 80, T0, T0 + (uint64_t)i);
            (void)flux_gate_news("race.example", 80, T0 + (uint64_t)i);
        }
    }
    return NULL;
}

static void test_hostgate_threads(void) {
    SUITE("hostgate.c — threads");

    for (int mode = 0; mode < 2; mode++) {
        flux_gate_reset();
        pthread_t th[GATE_THREADS];
        gate_job_t job[GATE_THREADS];
        for (int i = 0; i < GATE_THREADS; i++) {
            job[i] = (gate_job_t){ .id = i, .with_refusals = mode };
            pthread_create(&th[i], NULL, gate_thread, &job[i]);
        }
        long granted = 0;
        for (int i = 0; i < GATE_THREADS; i++) { pthread_join(th[i], NULL); granted += job[i].granted; }

        uint32_t limit, active;
        GATE_STATS("race.example", 80, limit, active);
        EXPECT_EQ(active, 0);                                                   /* every grant was released */
        EXPECT(limit >= HOSTGATE_MIN && limit <= HOSTGATE_OPEN);
        if (mode == 0) EXPECT_EQ(granted, (long)GATE_THREADS * GATE_ROUNDS);    /* nothing refused: nothing denied */
        else           EXPECT(granted > 0);
    }
}

static void print_summary(void) {
    int total = g_pass + g_fail + g_skip;
    printf("\n%s%s─────────────────────────────%s\n", BOLD, CYAN, RESET);
    printf("%s  Results%s\n", BOLD, RESET);
    printf("%s─────────────────────────────%s\n", CYAN, RESET);
    printf("  %s✔  Passed : %d%s\n", GREEN,  g_pass, RESET);
    printf("  %s✘  Failed : %d%s\n", g_fail ? RED : DIM, g_fail, RESET);
    printf("  %s-  Skipped: %d%s\n", DIM, g_skip, RESET);
    printf("  %s   Total  : %d%s\n", BOLD, total, RESET);
    printf("%s─────────────────────────────%s\n\n", CYAN, RESET);

    if (g_fail > 0) {
        printf("  %s%sFAILED%s\n\n", BOLD, RED, RESET);
    } else {
        printf("  %s%sALL TESTS PASSED%s\n\n", BOLD, GREEN, RESET);
    }
}


/* ── Suite 9: connection pool ─────────────────────────────────────────────── */
/* Real sockets on the loopback: what the pool decides about a connection (is the peer still there?) is a fact about
 * a socket, and a mock would only test the mock. The pool is keyed by the connection's host *name*, so one listener
 * serves any number of "servers": each connection is given the name it is to be known by. */
#define PT0 5000000ull                       /* an arbitrary "now" (ms) */

static int      pool_lfd = -1;
static uint16_t pool_port;

static void pool_listen(void) {
    struct sockaddr_in a;
    memset(&a, 0, sizeof a);
    a.sin_family      = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    pool_lfd = socket(AF_INET, SOCK_STREAM, 0);
    if (bind(pool_lfd, (struct sockaddr *)&a, sizeof a) != 0 || listen(pool_lfd, 512) != 0) {
        perror("pool test listener");
        exit(2);
    }
    socklen_t l = sizeof a;
    getsockname(pool_lfd, (struct sockaddr *)&a, &l);
    pool_port = ntohs(a.sin_port);
}

static struct sockaddr_in pool_peer_addr(uint16_t port) {
    struct sockaddr_in a;
    memset(&a, 0, sizeof a);
    a.sin_family      = AF_INET;
    a.sin_port        = htons(port);
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    return a;
}

/* A connection to the listener, known as `host`, in the state a segment leaves it in when it has read a response to
 * the end. *peer (if not NULL) receives the server's end of it. */
static flux_conn_t *pool_conn(const char *host, int *peer) {
    flux_conn_t *c = flux_conn_new(host, pool_port, 0);
    if (!c) return NULL;
    struct sockaddr_in a = pool_peer_addr(pool_port);
    flux_conn_set_addr(c, (const struct sockaddr *)&a, sizeof a);
    if (flux_conn_start_connect(c) < 0) { flux_conn_close(c); return NULL; }
    struct pollfd p = { .fd = c->fd, .events = POLLOUT };
    poll(&p, 1, 2000);
    if (flux_conn_finish_connect(c) != 1) { flux_conn_close(c); return NULL; }
    if (peer) *peer = accept(pool_lfd, NULL, NULL);
    c->keepalive      = 1;
    c->requests_left  = UINT32_MAX;
    return c;
}

static int peer_closed(int fd) {             /* did the other end close the connection? */
    struct pollfd p = { .fd = fd, .events = POLLIN };
    if (poll(&p, 1, 1000) != 1) return 0;
    char b;
    return recv(fd, &b, 1, MSG_DONTWAIT) == 0;
}

static int peer_quiet(int fd) {              /* has nothing at all happened on the other end? */
    struct pollfd p = { .fd = fd, .events = POLLIN };
    return poll(&p, 1, 30) == 0;
}

static void pool_reset(void) {
    flux_pool_set_idle_ms(FLUX_CONN_IDLE_DEFAULT_S * 1000u);
    flux_pool_close_all();
}

static void close_all_fds(int *fds, int n) {
    for (int i = 0; i < n; i++) if (fds[i] >= 0) close(fds[i]);
}

static void test_pool_policy(void) {
    SUITE("connection.c — how long a connection is kept");
    pool_reset();
    flux_conn_t k;
    memset(&k, 0, sizeof k);
    k.requests_left = UINT32_MAX;

    EXPECT_EQ(flux_pool_idle_ms(), 10000);
    EXPECT_EQ(flux_pool_enabled(), 1);
    EXPECT_EQ(flux_pool_keep_ms(&k), 10000);                    /* the server said nothing: our time */

    k.idle_hint_ms = 30000;  EXPECT_EQ(flux_pool_keep_ms(&k), 10000);    /* it is patient: our time still */
    k.idle_hint_ms = 12000;  EXPECT_EQ(flux_pool_keep_ms(&k), 9600);     /* 12 s less a fifth */
    k.idle_hint_ms = 5000;   EXPECT_EQ(flux_pool_keep_ms(&k), 4000);     /* ...less one second, where a fifth is less */
    k.idle_hint_ms = 1200;   EXPECT_EQ(flux_pool_keep_ms(&k), 200);
    k.idle_hint_ms = 1000;   EXPECT_EQ(flux_pool_keep_ms(&k), 0);        /* about to be closed: not worth it */
    k.idle_hint_ms = 1;      EXPECT_EQ(flux_pool_keep_ms(&k), 0);        /* "timeout=0" */
    k.idle_hint_ms = 0;
    k.requests_left = 1;     EXPECT_EQ(flux_pool_keep_ms(&k), 10000);
    k.requests_left = 0;     EXPECT_EQ(flux_pool_keep_ms(&k), 0);        /* "max=0": the server takes no more */
    k.requests_left = UINT32_MAX;

    EXPECT_EQ(flux_pool_set_idle_ms(2000), 0);
    EXPECT_EQ(flux_pool_keep_ms(&k), 2000);
    k.idle_hint_ms = 30000;  EXPECT_EQ(flux_pool_keep_ms(&k), 2000);     /* never longer than ours */
    k.idle_hint_ms = 0;
    EXPECT_EQ(flux_pool_set_idle_ms(120000), 0);                /* the ceiling is allowed... */
    EXPECT_EQ(flux_pool_set_idle_ms(120001), -1);               /* ...and nothing above it */
    EXPECT_EQ(flux_last_error(), FLUX_ERR_BAD_STATE);
    EXPECT_EQ(flux_pool_idle_ms(), 120000);                     /* a refused value changes nothing */
    EXPECT_EQ(flux_pool_set_idle_ms(0), 0);
    EXPECT_EQ(flux_pool_enabled(), 0);
    EXPECT_EQ(flux_pool_keep_ms(&k), 0);
    pool_reset();
}

static void test_pool_take_give(void) {
    SUITE("connection.c — pool: give, take, and what makes a connection the right one");
    pool_reset();
    int peer[4] = { -1, -1, -1, -1 };

    EXPECT(flux_pool_take("a.test", pool_port, 0, NULL, 0, PT0) == NULL);        /* an empty pool has nothing */

    flux_conn_t *c = pool_conn("a.test", &peer[0]);
    EXPECT(c != NULL);
    c->bytes_recv = 99; c->bytes_sent = 42; c->reused = 1;
    flux_pool_give(c, PT0);
    EXPECT_EQ(flux_pool_idle_count(), 1);
    EXPECT(peer_quiet(peer[0]));                                 /* kept: not closed */

    /* the key: name, port, TLS — and the peer address, when one is asked for */
    EXPECT(flux_pool_take("b.test", pool_port, 0, NULL, 0, PT0 + 1) == NULL);
    EXPECT(flux_pool_take("a.test", (uint16_t)(pool_port + 1), 0, NULL, 0, PT0 + 1) == NULL);
    EXPECT(flux_pool_take("a.test", pool_port, 1, NULL, 0, PT0 + 1) == NULL);
    struct sockaddr_in other = pool_peer_addr((uint16_t)(pool_port + 1));
    EXPECT(flux_pool_take("a.test", pool_port, 0, (const struct sockaddr *)&other, sizeof other, PT0 + 1) == NULL);
    EXPECT_EQ(flux_pool_idle_count(), 1);                        /* a miss takes nothing */

    struct sockaddr_in same = pool_peer_addr(pool_port);
    flux_conn_t *t = flux_pool_take("A.TEST", pool_port, 0, (const struct sockaddr *)&same, sizeof same, PT0 + 1);
    EXPECT(t == c);                                              /* names are not case-sensitive */
    EXPECT_EQ(flux_pool_idle_count(), 0);
    EXPECT_EQ(t->reused, 1);
    EXPECT(t->bytes_recv == 0 && t->bytes_sent == 0);            /* a fresh count: it is told apart by what it hears next */
    EXPECT(flux_pool_take("a.test", pool_port, 0, NULL, 0, PT0 + 1) == NULL);    /* and it is gone from the pool */

    /* given back and taken again, with no address asked for */
    t->reused = 0;
    flux_pool_give(t, PT0 + 2);
    t = flux_pool_take("a.test", pool_port, 0, NULL, 0, PT0 + 3);
    EXPECT(t == c);
    EXPECT(peer_quiet(peer[0]));

    /* most recently idle first */
    flux_conn_t *c2 = pool_conn("a.test", &peer[1]);
    flux_conn_t *c3 = pool_conn("a.test", &peer[2]);
    flux_pool_give(c2, PT0 + 4);
    flux_pool_give(c3, PT0 + 5);
    flux_pool_give(t,  PT0 + 6);
    EXPECT_EQ(flux_pool_idle_count(), 3);
    EXPECT(flux_pool_take("a.test", pool_port, 0, NULL, 0, PT0 + 7) == t);
    EXPECT(flux_pool_take("a.test", pool_port, 0, NULL, 0, PT0 + 7) == c3);
    EXPECT(flux_pool_take("a.test", pool_port, 0, NULL, 0, PT0 + 7) == c2);
    EXPECT(flux_pool_take("a.test", pool_port, 0, NULL, 0, PT0 + 7) == NULL);
    flux_conn_close(t); flux_conn_close(c2); flux_conn_close(c3);
    close_all_fds(peer, 4);
    pool_reset();
}

static void test_pool_went_stale(void) {
    SUITE("connection.c — a kept connection that breaks before the server has said a word is not the server's fault");
    pool_reset();
    flux_conn_t k;
    memset(&k, 0, sizeof k);

    EXPECT(!flux_conn_went_stale(NULL, FLUX_ERR_NETWORK));                  /* nothing to blame it on */
    EXPECT(!flux_conn_went_stale(&k, FLUX_ERR_NETWORK));                    /* made for this request: not a kept one */
    k.reused = 1;
    const flux_error_t because[] = { FLUX_ERR_NETWORK, FLUX_ERR_RESET, FLUX_ERR_PIPE, FLUX_ERR_TLS_IO, FLUX_ERR_SYS };
    for (size_t i = 0; i < sizeof because / sizeof because[0]; i++)
        EXPECT(flux_conn_went_stale(&k, because[i]));                       /* closed, reset, or written to in vain */
    EXPECT(!flux_conn_went_stale(&k, FLUX_ERR_TIMEOUT_));                   /* reached, and silent: nothing was closed */
    k.bytes_recv = 1;
    for (size_t i = 0; i < sizeof because / sizeof because[0]; i++)
        EXPECT(!flux_conn_went_stale(&k, because[i]));                      /* it had begun to answer: the server's own */

    /* what the pool hands over is exactly such a connection, until it hears something */
    int peer = -1;
    flux_conn_t *c = pool_conn("s.test", &peer);
    EXPECT(c != NULL);
    c->bytes_recv = 700;                                                    /* the response it carried before */
    EXPECT(!flux_conn_went_stale(c, FLUX_ERR_NETWORK));                     /* not taken yet */
    flux_pool_give(c, PT0);
    flux_conn_t *t = flux_pool_take("s.test", pool_port, 0, NULL, 0, PT0 + 1);
    EXPECT(t == c);
    EXPECT(flux_conn_went_stale(t, FLUX_ERR_NETWORK));
    EXPECT(!flux_conn_went_stale(t, FLUX_ERR_TIMEOUT_));
    t->bytes_recv = 1;                                                      /* a byte of the answer */
    EXPECT(!flux_conn_went_stale(t, FLUX_ERR_NETWORK));
    flux_pool_give(t, PT0 + 2);                                             /* and once given back it is not "taken" any more */
    EXPECT(!flux_conn_went_stale(t, FLUX_ERR_NETWORK));
    flux_conn_close(flux_pool_take("s.test", pool_port, 0, NULL, 0, PT0 + 3));
    close_all_fds(&peer, 1);
    pool_reset();
}

static void test_pool_refusals(void) {
    SUITE("connection.c — pool: what is not kept");
    pool_reset();
    int peer[8];
    for (int i = 0; i < 8; i++) peer[i] = -1;
    flux_conn_t *c;

    c = pool_conn("r.test", &peer[0]);  c->keepalive = 0;                       /* the server said it will close it */
    flux_pool_give(c, PT0);
    EXPECT(peer_closed(peer[0]));

    c = pool_conn("r.test", &peer[1]);  c->requests_left = 0;                   /* ...or that it takes no more */
    flux_pool_give(c, PT0);
    EXPECT(peer_closed(peer[1]));

    c = pool_conn("r.test", &peer[2]);  c->idle_hint_ms = 1000;                 /* ...or will not keep it long */
    flux_pool_give(c, PT0);
    EXPECT(peer_closed(peer[2]));

    c = pool_conn("r.test", &peer[3]);  c->state = CONN_STATE_ERROR;            /* broken */
    flux_pool_give(c, PT0);
    EXPECT(peer_closed(peer[3]));

    c = pool_conn("r.test", &peer[4]);  c->rbuf[0] = 'x'; c->rbuf_end = 1;      /* bytes of the response left unread */
    flux_pool_give(c, PT0);
    EXPECT(peer_closed(peer[4]));

    c = pool_conn("r.test", &peer[5]);  c->addr_len = 0;                        /* nobody can say which peer it is */
    flux_pool_give(c, PT0);
    EXPECT(peer_closed(peer[5]));

    flux_pool_set_idle_ms(0);                                                   /* reuse switched off */
    c = pool_conn("r.test", &peer[6]);
    flux_pool_give(c, PT0);
    EXPECT(peer_closed(peer[6]));
    pool_reset();

    flux_pool_give(NULL, PT0);                                                  /* nothing is nothing */
    EXPECT_EQ(flux_pool_idle_count(), 0);                                       /* none of them was ever kept */
    c = pool_conn("r.test", &peer[7]);                                          /* and the good one is */
    flux_pool_give(c, PT0);
    EXPECT_EQ(flux_pool_idle_count(), 1);
    EXPECT(peer_quiet(peer[7]));
    close_all_fds(peer, 8);
    pool_reset();
}

static void test_pool_liveness(void) {
    SUITE("connection.c — pool: a connection is looked at before it is trusted");
    pool_reset();
    int peer[4] = { -1, -1, -1, -1 };

    flux_conn_t *c = pool_conn("l.test", &peer[0]);
    flux_pool_give(c, PT0);
    close(peer[0]); peer[0] = -1;                                  /* the server hangs up on the idle connection */
    struct pollfd p = { .fd = -1 };  (void)p;
    usleep(20000);
    EXPECT(flux_pool_take("l.test", pool_port, 0, NULL, 0, PT0 + 1) == NULL);
    EXPECT_EQ(flux_pool_idle_count(), 0);                          /* ...and it is not handed out, nor kept */

    c = pool_conn("l.test", &peer[1]);
    flux_pool_give(c, PT0);
    EXPECT_EQ((int)send(peer[1], "HTTP/1.1 200 OK\r\n", 17, 0), 17);   /* the server says something nobody asked for */
    usleep(20000);
    EXPECT(flux_pool_take("l.test", pool_port, 0, NULL, 0, PT0 + 1) == NULL);
    EXPECT_EQ(flux_pool_idle_count(), 0);

    /* a dead one in front of a good one: the good one is found */
    flux_conn_t *good = pool_conn("l.test", &peer[2]);
    flux_conn_t *dead = pool_conn("l.test", &peer[3]);
    flux_pool_give(good, PT0);
    flux_pool_give(dead, PT0 + 1);                                 /* the one taken first */
    close(peer[3]); peer[3] = -1;
    usleep(20000);
    flux_conn_t *t = flux_pool_take("l.test", pool_port, 0, NULL, 0, PT0 + 2);
    EXPECT(t == good);
    EXPECT_EQ(flux_pool_idle_count(), 0);
    flux_conn_close(t);
    close_all_fds(peer, 4);
    pool_reset();
}

static void test_pool_expiry(void) {
    SUITE("connection.c — pool: connections that have waited too long");
    pool_reset();
    int peer[7];
    for (int i = 0; i < 7; i++) peer[i] = -1;

    flux_conn_t *c = pool_conn("e.test", &peer[0]);
    flux_pool_give(c, PT0);                                        /* good until PT0 + 10000 */
    flux_conn_t *t = flux_pool_take("e.test", pool_port, 0, NULL, 0, PT0 + 9999);
    EXPECT(t == c);                                                /* the last moment it is good */
    flux_pool_give(t, PT0);
    EXPECT(flux_pool_take("e.test", pool_port, 0, NULL, 0, PT0 + 10000) == NULL);
    EXPECT(peer_closed(peer[0]));                                  /* an expired connection is closed, not just skipped */
    EXPECT_EQ(flux_pool_idle_count(), 0);

    /* the server's own idea of how long it will wait cuts it short */
    c = pool_conn("e.test", &peer[1]);  c->idle_hint_ms = 5000;
    flux_pool_give(c, PT0);                                        /* good until PT0 + 4000 */
    EXPECT(flux_pool_take("e.test", pool_port, 0, NULL, 0, PT0 + 4000) == NULL);
    EXPECT(peer_closed(peer[1]));

    /* the reaper closes them without anyone asking for one */
    flux_conn_t *a = pool_conn("e.test", &peer[2]);
    flux_conn_t *b = pool_conn("e.test", &peer[3]);
    flux_conn_t *d = pool_conn("f.test", &peer[4]);
    flux_pool_give(a, PT0);                                        /* until PT0 + 10000 */
    flux_pool_give(b, PT0 + 6000);                                 /* until PT0 + 16000 */
    flux_pool_give(d, PT0 + 3000);                                 /* until PT0 + 13000 */
    flux_pool_reap(PT0 + 9999);
    EXPECT_EQ(flux_pool_idle_count(), 3);
    flux_pool_reap(PT0 + 10000);
    EXPECT_EQ(flux_pool_idle_count(), 2);
    EXPECT(peer_closed(peer[2]) && peer_quiet(peer[3]) && peer_quiet(peer[4]));
    flux_pool_reap(PT0 + 13000);
    EXPECT_EQ(flux_pool_idle_count(), 1);
    EXPECT(peer_closed(peer[4]) && peer_quiet(peer[3]));
    flux_pool_reap(PT0 + 16000);
    EXPECT_EQ(flux_pool_idle_count(), 0);
    EXPECT(peer_closed(peer[3]));

    /* expired ones are cleared out when something else is given, so a server that is never asked again leaves nothing behind */
    a = pool_conn("g.test", &peer[5]);
    flux_pool_give(a, PT0);
    flux_conn_t *z = pool_conn("h.test", &peer[6]);
    flux_pool_give(z, PT0 + 20000);
    EXPECT_EQ(flux_pool_idle_count(), 1);
    EXPECT(peer_closed(peer[5]));
    close_all_fds(peer, 7);
    pool_reset();
}

static void test_pool_caps(void) {
    SUITE("connection.c — pool: at most so many, the stalest give way");
    pool_reset();
    EXPECT_EQ(FLUX_CONN_POOL_PER_HOST, 8);
    EXPECT_EQ(FLUX_CONN_POOL_MAX, 64);

    /* one server: the ninth connection makes the one that has waited longest give way */
    int peer[9];
    flux_conn_t *c[9];
    for (int i = 0; i < 9; i++) { peer[i] = -1; c[i] = pool_conn("p.test", &peer[i]); }
    for (int i = 0; i < 9; i++) flux_pool_give(c[i], PT0 + (uint64_t)i);
    EXPECT_EQ(flux_pool_idle_count(), 8);
    EXPECT(peer_closed(peer[0]));                                  /* the first given is the stalest */
    int quiet = 1;
    for (int i = 1; i < 9; i++) quiet &= peer_quiet(peer[i]);
    EXPECT(quiet);
    EXPECT(flux_pool_take("p.test", pool_port, 0, NULL, 0, PT0 + 20) == c[8]);   /* newest first, as ever */
    flux_conn_close(c[8]);
    close_all_fds(peer, 9);
    pool_reset();

    /* many servers: 9 servers keeping 7 each is 63; a tenth and an eleventh with one each make 65 (no server is over its
     * own limit, so it is the total that is), and the connection that has waited longest of all goes */
    enum { HOSTS = 9, EACH = 7, TOTAL = HOSTS * EACH + 2 };
    static int      fds[TOTAL];
    flux_conn_t    *conns[TOTAL];
    int n = 0;
    for (int h = 0; h < HOSTS + 2; h++) {
        char name[16];
        snprintf(name, sizeof name, "q%d.test", h);
        for (int i = 0; i < (h < HOSTS ? EACH : 1); i++, n++) { fds[n] = -1; conns[n] = pool_conn(name, &fds[n]); }
    }
    EXPECT_EQ(n, TOTAL);
    for (int i = 0; i < n; i++) flux_pool_give(conns[i], PT0 + (uint64_t)i);
    EXPECT_EQ(flux_pool_idle_count(), 64);
    EXPECT(peer_closed(fds[0]));                                   /* the one that had waited longest of all */
    EXPECT(peer_quiet(fds[1]) && peer_quiet(fds[n - 1]));
    flux_pool_close_all();
    EXPECT_EQ(flux_pool_idle_count(), 0);
    int all_closed = 1;
    for (int i = 1; i < n; i++) all_closed &= peer_closed(fds[i]);
    EXPECT(all_closed);                                            /* close_all says goodbye to every one of them */
    close_all_fds(fds, n);
    pool_reset();
}

static void test_pool_drop_host(void) {
    SUITE("connection.c — pool: a server that says no loses the connections kept for it");
    pool_reset();
    int peer[7];
    for (int i = 0; i < 7; i++) peer[i] = -1;

    for (int i = 0; i < 3; i++) flux_pool_give(pool_conn("x.test", &peer[i]), PT0);
    for (int i = 3; i < 6; i++) flux_pool_give(pool_conn("y.test", &peer[i]), PT0);
    EXPECT_EQ(flux_pool_idle_count(), 6);

    flux_pool_drop_host("X.test", (uint16_t)(pool_port + 1));      /* another port: not this server */
    EXPECT_EQ(flux_pool_idle_count(), 6);
    flux_pool_drop_host("x.test", pool_port);
    EXPECT_EQ(flux_pool_idle_count(), 3);
    EXPECT(peer_closed(peer[0]) && peer_closed(peer[1]) && peer_closed(peer[2]));
    EXPECT(peer_quiet(peer[3]) && peer_quiet(peer[4]) && peer_quiet(peer[5]));
    EXPECT(flux_pool_take("x.test", pool_port, 0, NULL, 0, PT0 + 1) == NULL);
    flux_conn_t *y = flux_pool_take("y.test", pool_port, 0, NULL, 0, PT0 + 1);
    EXPECT(y != NULL);
    flux_conn_close(y);
    flux_pool_drop_host("nobody.test", pool_port);                 /* nothing to drop is not an error */
    EXPECT_EQ(flux_pool_idle_count(), 2);

    /* switching reuse off closes what is kept */
    EXPECT_EQ(flux_pool_set_idle_ms(0), 0);
    EXPECT_EQ(flux_pool_idle_count(), 0);
    EXPECT(peer_closed(peer[4]) && peer_closed(peer[5]));
    close_all_fds(peer, 7);
    pool_reset();
}

/* Threads taking and giving connections to a few servers while another reaps and drops: a connection must never be in
 * two hands, in the pool and in a hand, or closed while it is held. (The sanitizers do the rest: the suite is also
 * built with ThreadSanitizer.) */
#define PT_THREADS 4
#define PT_ROUNDS  300
static volatile int pool_stop;
static volatile int pool_double_owner;
static volatile int pool_dead_handed;

static void *pool_worker(void *arg) {
    long id = (long)arg;
    char host[16];
    for (int i = 0; i < PT_ROUNDS; i++) {
        snprintf(host, sizeof host, "t%ld.test", (id + i) % 3);
        flux_conn_t *c = flux_pool_take(host, pool_port, 0, NULL, 0, PT0);
        if (!c) c = pool_conn(host, NULL);
        if (!c) continue;
        if (c->state != CONN_STATE_READY || c->fd < 0) pool_dead_handed = 1;
        c->bytes_sent = (uint64_t)id + 1;                          /* mine */
        sched_yield();
        if (c->bytes_sent != (uint64_t)id + 1) pool_double_owner = 1;
        c->bytes_sent = 0;
        flux_pool_give(c, PT0);
    }
    return NULL;
}

static void *pool_meddler(void *arg) {
    (void)arg;
    for (int i = 0; !pool_stop; i++) {
        if (i % 3 == 0) flux_pool_reap(PT0 + 20000);               /* everything idle has expired */
        if (i % 7 == 0) flux_pool_drop_host("t1.test", pool_port);
        (void)flux_pool_idle_count();
        sched_yield();
    }
    return NULL;
}

static void test_pool_threads(void) {
    SUITE("connection.c — pool: threads");
    pool_reset();
    pool_stop = pool_double_owner = pool_dead_handed = 0;
    pthread_t w[PT_THREADS], m;
    pthread_create(&m, NULL, pool_meddler, NULL);
    for (long i = 0; i < PT_THREADS; i++) pthread_create(&w[i], NULL, pool_worker, (void *)i);
    for (int i = 0; i < PT_THREADS; i++) pthread_join(w[i], NULL);
    pool_stop = 1;
    pthread_join(m, NULL);
    EXPECT_EQ(pool_double_owner, 0);
    EXPECT_EQ(pool_dead_handed, 0);
    EXPECT(flux_pool_idle_count() >= 0 && flux_pool_idle_count() <= FLUX_CONN_POOL_MAX);
    flux_pool_close_all();
    EXPECT_EQ(flux_pool_idle_count(), 0);
    pool_reset();
}


int main(void) {
    printf("\n%s%s FluxDM Phase 1 — Unit Tests%s\n", BOLD, CYAN, RESET);

    test_errors();
    test_errors_thread_isolation();
    test_bandwidth();
    test_checksum();
    test_resume();
    test_http_url_redact();
    test_resume_files();
    test_http_url_parse();
    test_http_headers();
    test_hostgate_slots();
    test_hostgate_refusals();
    test_hostgate_pause_and_pacing();
    test_hostgate_recovery();
    test_hostgate_table();
    test_hostgate_policy();
    test_hostgate_patience();
    test_hostgate_news();
    test_hostgate_threads();
    pool_listen();
    test_pool_policy();
    test_pool_take_give();
    test_pool_went_stale();
    test_pool_refusals();
    test_pool_liveness();
    test_pool_expiry();
    test_pool_caps();
    test_pool_drop_host();
    test_pool_threads();
    close(pool_lfd);

    print_summary();
    return g_fail > 0 ? 1 : 0;
}
