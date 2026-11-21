# FluxDM — tests/Makefile
#
#   make unit          build test_unit     (errors, bandwidth, checksum, resume, http, host gate ...)
#   make unit-io       build test_unit_io  (URL handling, HTTP head parser, IPC framing, default socket path)
#   make unit-net      build test_unit_net (the same layers from another angle, plus the limiter's burst depth)
#   make unit-sandbox  build test_unit_sandbox (no_new_privs, the system call filter), twice: with the sanitizers
#                      and plain, the configuration the core ships in
#   make run-unit      build and run all the unit suites
#   make integration   smoke tests against a private core instance (needs ../core/fluxdm-core)
#   make core-tests    the full behavioural suite (several minutes; add QUICK=1 for a shorter run)
#   make clean
#
# Everything is built with AddressSanitizer + UndefinedBehaviorSanitizer, except test_unit_sandbox_plain.

CC      := gcc
CFLAGS  := -std=c11 -Wall -Wextra -g3 -O0 -D_GNU_SOURCE \
           -I../core/include -I../core/src -I../ipc \
           -fsanitize=address,undefined \
           -fno-omit-frame-pointer
LDFLAGS := -lpthread -lssl -lcrypto \
           -fsanitize=address,undefined

SRCS := test_unit.c \
        ../core/src/errors.c \
        ../core/src/bandwidth.c \
        ../core/src/checksum.c \
        ../core/src/resume.c \
        ../core/src/hostgate.c \
        ../core/src/protocol/http.c \
        ../core/src/protocol/https.c \
        ../core/src/connection.c

IO_SRCS := test_unit_io.c \
        ../core/src/errors.c \
        ../core/src/protocol/http.c \
        ../core/src/protocol/https.c \
        ../core/src/connection.c \
        ../core/src/ipc/frame_io.c \
        ../core/src/ipc/sock_path.c

NET_SRCS := test_unit_net.c \
        ../core/src/errors.c \
        ../core/src/bandwidth.c \
        ../core/src/protocol/http.c \
        ../core/src/protocol/https.c \
        ../core/src/connection.c \
        ../core/src/ipc/frame_io.c

SANDBOX_SRCS := test_unit_sandbox.c \
        ../core/src/sandbox.c

# The sanitizers change what the filter must allow (the leak checker needs ptrace), so the suite is also built
# without them: that is the configuration the core is released in.
PLAIN_CFLAGS := -std=c11 -Wall -Wextra -O2 -D_GNU_SOURCE -I../core/include -I../core/src -I../ipc

.PHONY: all unit unit-io unit-net unit-sandbox run-unit integration core-tests clean

all: unit unit-io unit-net unit-sandbox

unit: $(SRCS)
	@echo "  CC  test_unit"
	@$(CC) $(CFLAGS) -o test_unit $(SRCS) $(LDFLAGS)
	@echo "  ✔  Built test_unit (ASan + UBSan enabled)"

unit-io: $(IO_SRCS) ../core/src/ipc/frame_io.h ../core/src/ipc/sock_path.h
	@echo "  CC  test_unit_io"
	@$(CC) $(CFLAGS) -o test_unit_io $(IO_SRCS) $(LDFLAGS)
	@echo "  ✔  Built test_unit_io (ASan + UBSan enabled)"

unit-net: $(NET_SRCS) ../core/src/ipc/frame_io.h
	@echo "  CC  test_unit_net"
	@$(CC) $(CFLAGS) -o test_unit_net $(NET_SRCS) $(LDFLAGS)
	@echo "  ✔  Built test_unit_net (ASan + UBSan enabled)"

unit-sandbox: $(SANDBOX_SRCS) ../core/src/sandbox.h
	@echo "  CC  test_unit_sandbox"
	@$(CC) $(CFLAGS) -o test_unit_sandbox $(SANDBOX_SRCS) $(LDFLAGS)
	@echo "  CC  test_unit_sandbox_plain"
	@$(CC) $(PLAIN_CFLAGS) -o test_unit_sandbox_plain $(SANDBOX_SRCS) -lpthread
	@echo "  ✔  Built test_unit_sandbox (ASan + UBSan) and test_unit_sandbox_plain"

run-unit: unit unit-io unit-net unit-sandbox
	@./test_unit
	@./test_unit_io
	@./test_unit_net
	@./test_unit_sandbox
	@./test_unit_sandbox_plain

integration:
	@echo "  PY  test_integration.py"
	@python3 test_integration.py

core-tests:
	@python3 test_core.py $(if $(QUICK),--quick,)

clean:
	@rm -f test_unit test_unit_io test_unit_net test_unit_sandbox test_unit_sandbox_plain
	@echo "  ✔  Cleaned"
