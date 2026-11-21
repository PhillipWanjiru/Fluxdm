/* FluxDM — tests/shim_disk.c
 *
 * Preloaded into a core by tests/test_core.py (test_disk_space). What a test cannot get from the file system it runs
 * on, and a core meets on other people's disks. Each behaviour is chosen with an environment variable; with none set
 * every call is the real one.
 *
 *   FLUXSHIM_FALLOCATE=unsupported
 *       fallocate fails with EOPNOTSUPP, as on vfat, NFS before 4.2 and many FUSE and network file systems. The core
 *       then sizes the output file with ftruncate, which reserves nothing, so the only thing standing between a full
 *       disk and a download that runs for hours is the core's own look at the free space.
 *   FLUXSHIM_FALLOCATE=partial
 *       fallocate really allocates 256 MiB and then fails with ENOSPC: what ext4 does when something else takes the
 *       space it was counting on (it keeps the extents it had got). The core has to give them back.
 *   FLUXSHIM_STATVFS=zero
 *       fstatvfs answers with a zeroed structure, as some FUSE and phone mounts do: a file system that reports no
 *       capacity at all has not said it is full.
 *   FLUXSHIM_STATVFS=error
 *       fstatvfs fails (ENOSYS): a file system that cannot say how much room it has has not said it is full either.
 *
 *   gcc -shared -fPIC -o shim_disk.so tests/shim_disk.c -ldl
 */

#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/statvfs.h>
#include <sys/types.h>

#define PARTIAL_BYTES (256LL << 20)

static int is(const char *var, const char *value) {
    const char *v = getenv(var);
    return v && strcmp(v, value) == 0;
}

static int fake_fallocate(int (*real)(int, int, off64_t, off64_t), int fd, int mode, off64_t offset, off64_t len) {
    if (is("FLUXSHIM_FALLOCATE", "unsupported")) {
        errno = EOPNOTSUPP;
        return -1;
    }
    if (is("FLUXSHIM_FALLOCATE", "partial")) {
        if (real) (void)real(fd, mode, offset, len < PARTIAL_BYTES ? len : PARTIAL_BYTES);
        errno = ENOSPC;
        return -1;
    }
    return real ? real(fd, mode, offset, len) : (errno = ENOSYS, -1);
}

int fallocate(int fd, int mode, off_t offset, off_t len) {
    static int (*real)(int, int, off64_t, off64_t);
    if (!real) real = (int (*)(int, int, off64_t, off64_t))dlsym(RTLD_NEXT, "fallocate64");
    return fake_fallocate(real, fd, mode, offset, len);
}

int fallocate64(int fd, int mode, off64_t offset, off64_t len) {
    static int (*real)(int, int, off64_t, off64_t);
    if (!real) real = (int (*)(int, int, off64_t, off64_t))dlsym(RTLD_NEXT, "fallocate64");
    return fake_fallocate(real, fd, mode, offset, len);
}

int fstatvfs(int fd, struct statvfs *buf) {
    static int (*real)(int, struct statvfs *);
    if (is("FLUXSHIM_STATVFS", "error")) { errno = ENOSYS; return -1; }
    if (is("FLUXSHIM_STATVFS", "zero")) { memset(buf, 0, sizeof *buf); return 0; }
    if (!real) real = (int (*)(int, struct statvfs *))dlsym(RTLD_NEXT, "fstatvfs");
    return real(fd, buf);
}

int fstatvfs64(int fd, struct statvfs64 *buf) {
    static int (*real)(int, struct statvfs64 *);
    if (is("FLUXSHIM_STATVFS", "error")) { errno = ENOSYS; return -1; }
    if (is("FLUXSHIM_STATVFS", "zero")) { memset(buf, 0, sizeof *buf); return 0; }
    if (!real) real = (int (*)(int, struct statvfs64 *))dlsym(RTLD_NEXT, "fstatvfs64");
    return real(fd, buf);
}
