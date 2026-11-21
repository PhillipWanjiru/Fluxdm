#!/usr/bin/env python3
"""
FluxDM — tests/mutation_sandbox.py

Does tests/test_unit_sandbox.c notice when the system call filter is wrong? Each mutation below changes one thing in a
copy of core/src/sandbox.c (drops a refused call, empties the namespace mask, allows a socket family it should not,
stops checking the architecture, ...), builds the unit suite against the copy, and requires it to FAIL. A mutation that
the suite survives is a gap in the suite, and this script exits 1.

    python3 -I tests/mutation_sandbox.py

Needs gcc. Takes about a minute: one build and one run of the suite per mutation. The real sources are never touched.
"""
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = (ROOT / "core" / "src" / "sandbox.c").read_text()

# (what is broken, text in sandbox.c, what replaces it)
MUTATIONS = [
    ("execve left out of the refused calls",
     "#ifdef __NR_execve\n    __NR_execve,\n#endif\n", ""),
    ("process_vm_writev left out of the refused calls",
     "#ifdef __NR_process_vm_writev\n    __NR_process_vm_writev,\n#endif\n", ""),
    ("a refused call allowed instead",
     "b_jump(b, JEQ, k_refused[i], deny, NO_LAB);", "b_jump(b, JEQ, k_refused[i], allow, NO_LAB);"),
    ("clone3 no longer answered with ENOSYS",
     "    b_jump(b, JEQ, NR_CLONE3, nosys, NO_LAB);\n", ""),
    ("the clone namespace mask is empty",
     "b_jump(b, JSET, CLONE_NS_MASK, deny, allow);", "b_jump(b, JSET, 0, deny, allow);"),
    ("CLONE_NEWUSER missing from the mask",
     "CLONE_NEWUSER | CLONE_NEWPID", "CLONE_NEWPID"),
    ("AF_PACKET allowed",
     "{ AF_UNIX, AF_INET, AF_INET6, AF_NETLINK }", "{ AF_UNIX, AF_INET, AF_INET6, AF_NETLINK, AF_PACKET }"),
    ("AF_NETLINK not allowed",
     "{ AF_UNIX, AF_INET, AF_INET6, AF_NETLINK }", "{ AF_UNIX, AF_INET, AF_INET6 }"),
    ("the x32 number range is not checked",
     "    b_jump(b, JSET, FLUX_X32_BIT, kill_, NO_LAB);\n", ""),
    ("the architecture is not checked",
     "b_jump(b, JEQ, FLUX_AUDIT_ARCH, NO_LAB, kill_);", "b_jump(b, JEQ, FLUX_AUDIT_ARCH, NO_LAB, NO_LAB);"),
    ("TIOCSTI allowed",
     "    b_jump(b, JEQ, TIOCSTI, deny, NO_LAB);\n", ""),
    ("TIOCLINUX allowed",
     "b_jump(b, JEQ, TIOCLINUX, deny, allow);", "b_jump(b, JEQ, TIOCLINUX, allow, allow);"),
    ("a fixed errno instead of the one asked for",
     "b_stmt(b, RET, SECCOMP_RET_ERRNO | (uint32_t)deny_errno);\n    b_bind(b, skip);\n\n    skip = b_label(b);",
     "b_stmt(b, RET, SECCOMP_RET_ERRNO | EPERM);\n    b_bind(b, skip);\n\n    skip = b_label(b);"),
    ("the filter no longer sets no_new_privs itself",
     "    if (flux_sandbox_no_new_privs() < 0) return -1;\n\n    struct sock_fprog", "    struct sock_fprog"),
    ("the errno is not validated",
     "if (deny_errno < 1 || deny_errno > 4095) { errno = EINVAL; return -1; }", ""),
    ("the count it reports is wrong",
     "return (int)N_REFUSED;", "return (int)N_REFUSED - 1;"),
]


def main():
    cc = shutil.which("gcc") or shutil.which("cc")
    if not cc:
        print("mutation_sandbox: no C compiler", file=sys.stderr)
        return 2
    survived = 0
    with tempfile.TemporaryDirectory(prefix="fluxmut_") as tmp:
        work = Path(tmp)
        shutil.copy(ROOT / "core" / "src" / "sandbox.h", work / "sandbox.h")
        exe = work / "t"
        for name, old, new in MUTATIONS:
            if old not in SRC:
                print(f"  ??  {name}: the text to change is not in sandbox.c any more; update this script")
                survived += 1
                continue
            (work / "sandbox.c").write_text(SRC.replace(old, new, 1))
            build = subprocess.run(
                [cc, "-std=c11", "-O2", "-D_GNU_SOURCE", "-w", "-I", str(work), "-I", str(ROOT / "core" / "include"),
                 "-o", str(exe), str(ROOT / "tests" / "test_unit_sandbox.c"), str(work / "sandbox.c"), "-lpthread"],
                capture_output=True, text=True)
            if build.returncode != 0:
                print(f"  ??  {name}: the mutated source does not compile\n{build.stderr[:400]}")
                survived += 1
                continue
            run = subprocess.run([str(exe)], capture_output=True, text=True, timeout=300)
            out = re.sub(r"\x1b\[[0-9;]*m", "", run.stdout)
            m = re.search(r"Failed\s*:\s*(\d+)", out)
            if run.returncode != 0:
                print(f"  ✔  caught    {name}  ({m.group(1) if m else '?'} checks failed)")
            else:
                print(f"  ✘  SURVIVED  {name}")
                survived += 1
    print(f"\n{len(MUTATIONS) - survived} of {len(MUTATIONS)} mutations caught")
    return 1 if survived else 0


if __name__ == "__main__":
    sys.exit(main())
