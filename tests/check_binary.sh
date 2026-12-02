#!/usr/bin/env bash
# FluxDM — tests/check_binary.sh
#
# Reads the hardening of a built executable back from the file itself, so that a toolchain whose defaults differ,
# or a Makefile change that drops a flag, cannot lose it without a test failing. The flags that ask for each
# property are in core/Makefile.
#
#   bash tests/check_binary.sh [path/to/fluxdm-core]      (default: core/fluxdm-core)
#
# What is checked:
#   pie          a position-independent executable, so ASLR moves the code as well as the heap and the stack
#   relro        a GNU_RELRO segment, and BIND_NOW: the GOT is read-only once start-up is over (full RELRO)
#   nx-stack     a GNU_STACK segment that is not executable
#   no-textrel   no relocation that writes into the code
#   no-rpath     no RPATH or RUNPATH, which could point the loader at a directory somebody else can write to
#   stack-guard  __stack_chk_fail is imported: functions with arrays carry a canary
#   fortify      a fortified libc call (__snprintf_chk and the like) is imported
#   cet          on x86-64: the IBT and SHSTK property note (control-flow protection)
#
# Exit status: 0 every property holds, 1 one does not, 2 the file cannot be examined (it is missing, it is not an
# ELF file, or readelf is not installed).
set -uo pipefail

bin="${1:-$(dirname "${BASH_SOURCE[0]}")/../core/fluxdm-core}"

if [[ ! -f "$bin" ]]; then
    echo "check_binary: $bin: no such file" >&2
    exit 2
fi
if ! command -v readelf >/dev/null 2>&1; then
    echo "check_binary: readelf not found (sudo apt install binutils)" >&2
    exit 2
fi

export LC_ALL=C
if ! hdr=$(readelf -hW "$bin" 2>/dev/null); then
    echo "check_binary: $bin: not an ELF file" >&2
    exit 2
fi
prog=$(readelf -lW "$bin" 2>/dev/null)
dyn=$(readelf -dW "$bin" 2>/dev/null)
syms=$(readelf --dyn-syms -W "$bin" 2>/dev/null)
notes=$(readelf -nW "$bin" 2>/dev/null)

failures=0
report() {          # report <name> <ok: 0|1> <what it means>
    if [[ "$2" == 1 ]]; then
        printf '  \342\234\224  %-12s %s\n' "$1" "$3"
    else
        printf '  \342\234\230  %-12s %s\n' "$1" "$3"
        failures=$((failures + 1))
    fi
}
has() {             # has <text> <extended regex>
    grep -Eq -- "$2" <<<"$1" && echo 1 || echo 0
}

echo "check_binary: $bin"

# A position-independent executable is a DYN object that names an interpreter; a shared library has no INTERP.
pie=0
[[ $(has "$hdr" 'Type:[[:space:]]+DYN') == 1 && $(has "$prog" '[[:space:]]INTERP[[:space:]]') == 1 ]] && pie=1
report pie "$pie" "position-independent executable"

relro=0
[[ $(has "$prog" 'GNU_RELRO') == 1 && $(has "$dyn" 'BIND_NOW|Flags:.*[[:space:]]NOW') == 1 ]] && relro=1
report relro "$relro" "GNU_RELRO and BIND_NOW (full RELRO)"

# No GNU_STACK header at all means an executable stack to the kernel on x86-64, so it has to be there, and RW only.
nx=0
[[ $(has "$prog" 'GNU_STACK') == 1 && $(has "$prog" 'GNU_STACK.*[[:space:]]RWE[[:space:]]') == 0 ]] && nx=1
report nx-stack "$nx" "non-executable stack"

report no-textrel "$([[ $(has "$dyn" 'TEXTREL') == 0 ]] && echo 1 || echo 0)" "no text relocations"
report no-rpath "$([[ $(has "$dyn" '\((RPATH|RUNPATH)\)') == 0 ]] && echo 1 || echo 0)" "no RPATH or RUNPATH"
report stack-guard "$(has "$syms" '__stack_chk_fail')" "stack protector (__stack_chk_fail is imported)"
# __stack_chk_fail is the stack protector's, not a fortified call: a name must end in _chk, with nothing after it.
report fortify "$(has "$syms" '__[a-z0-9_]+_chk(@|[[:space:]]|$)')" "fortified libc calls (a __*_chk function is imported)"

if [[ $(has "$hdr" 'Machine:.*X86-64') == 1 ]]; then
    report cet "$(has "$notes" 'x86 feature:.*IBT.*SHSTK|x86 feature:.*SHSTK.*IBT')" "control-flow protection (IBT and SHSTK)"
else
    printf '  -   %-12s %s\n' cet "not x86-64: not applicable"
fi

if [[ $failures -ne 0 ]]; then
    echo "check_binary: $failures propert$([[ $failures == 1 ]] && echo y || echo ies) missing from $bin" >&2
    exit 1
fi
echo "check_binary: all properties hold"
