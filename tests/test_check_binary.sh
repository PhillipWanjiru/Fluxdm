#!/usr/bin/env bash
# FluxDM — tests/test_check_binary.sh
#
# Does tests/check_binary.sh notice? A tiny program is built once with every protection, which must pass, and then
# again with one protection taken away at a time, each of which must fail and name the property that is missing.
# A check that cannot fail would say nothing about the core's binary.
#
#   bash tests/test_check_binary.sh
#
# Needs gcc and readelf. A variant the compiler or the target does not support is skipped, and said to be.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
check="$here/check_binary.sh"
cc="${CC:-gcc}"

for tool in "$cc" readelf; do
    command -v "$tool" >/dev/null 2>&1 || { echo "test_check_binary: $tool not found" >&2; exit 2; }
done

work="$(mktemp -d "${TMPDIR:-/tmp}/fluxbin_XXXXXX")"
trap 'rm -rf "$work"' EXIT

# A function with an array (the stack protector has something to guard) and a copy whose length the compiler cannot
# know (a fortified libc call is what remains: __memcpy_chk). The input comes from argv so nothing is folded away,
# and the program is never run: it is only looked at.
cat > "$work/t.c" <<'EOF'
#include <stdio.h>
#include <string.h>
int main(int argc, char **argv) {
    char buf[64];
    size_t n = argc > 1 ? strlen(argv[1]) : 0;
    memcpy(buf, argc > 1 ? argv[1] : "", n);
    puts(buf);
    return 0;
}
EOF

pass=0
fail=0
ok()  { printf '  \342\234\224  %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  \342\234\230  %s\n' "$1"; fail=$((fail + 1)); }

# Everything on. Flags the compiler refuses on this target are left out, like the Makefile does.
good=(-O2 -fPIE -pie -fstack-protector-strong -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=2
      "-Wl,-z,relro" "-Wl,-z,now" "-Wl,-z,noexecstack")
x86=0
[[ "$("$cc" -dumpmachine)" == x86_64* ]] && x86=1
if "$cc" -Werror -fcf-protection=full -x c -c -o /dev/null /dev/null 2>/dev/null; then
    good+=(-fcf-protection=full)
fi

build() {           # build <output> <flags...>
    local out="$1"; shift
    "$cc" "$@" -o "$out" "$work/t.c" 2>"$work/cc.log"
}

if ! build "$work/good" "${good[@]}"; then
    echo "test_check_binary: cannot build the reference program:" >&2
    cat "$work/cc.log" >&2
    exit 2
fi

echo "test_check_binary: a binary with every protection"
if bash "$check" "$work/good" >"$work/out.log" 2>&1; then
    ok "passes"
else
    bad "a fully protected binary was refused"
    cat "$work/out.log"
fi

# variant <label> <property that must be reported missing> <flags added after the good ones...>
variant() {
    local label="$1" prop="$2"; shift 2
    local exe="$work/v_${prop}"
    if ! build "$exe" "${good[@]}" "$@"; then
        printf '  -  %-34s skipped: this toolchain cannot build it\n' "$label"
        return
    fi
    local rc=0
    bash "$check" "$exe" >"$work/out.log" 2>&1 || rc=$?
    if [[ $rc -eq 1 ]] && grep -Eq "^  .*[^[:alnum:]]${prop}[[:space:]]" "$work/out.log" \
        && grep -E "^  .*[^[:alnum:]]${prop}[[:space:]]" "$work/out.log" | grep -q $'\342\234\230'; then
        ok "$label: refused, and $prop is named"
    else
        bad "$label: exit $rc, and $prop not named as missing"
        cat "$work/out.log"
    fi
}

echo "test_check_binary: one protection taken away at a time"
variant "no PIE"                  pie         -no-pie -fno-pie
variant "no RELRO"                relro       -Wl,-z,norelro
variant "lazy binding"            relro       -Wl,-z,lazy
variant "executable stack"        nx-stack    -Wl,-z,execstack
variant "RUNPATH into /tmp"       no-rpath    -Wl,-rpath,/tmp/somewhere -Wl,--enable-new-dtags
variant "RPATH into /tmp"         no-rpath    -Wl,-rpath,/tmp/somewhere -Wl,--disable-new-dtags
variant "no stack protector"      stack-guard -fno-stack-protector
variant "no fortification"        fortify     -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=0
if [[ $x86 == 1 ]]; then
    variant "no control-flow protection" cet  -fcf-protection=none
fi

echo "test_check_binary: bad input"
rc=0; bash "$check" "$work/missing" >/dev/null 2>&1 || rc=$?
[[ $rc -eq 2 ]] && ok "a missing file is exit 2" || bad "a missing file gave exit $rc, wanted 2"
printf 'not an executable\n' > "$work/text"
rc=0; bash "$check" "$work/text" >/dev/null 2>&1 || rc=$?
[[ $rc -eq 2 ]] && ok "a text file is exit 2" || bad "a text file gave exit $rc, wanted 2"

echo
echo "  Passed : $pass"
echo "  Failed : $fail"
[[ $fail -eq 0 ]]
