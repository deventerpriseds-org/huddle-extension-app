# usage: python3 .v2edit/mutgen.py <listfile.py> -> writes .v2edit/mut/<n>.a/.r and .v2edit/mut/run-<tag>.sh
import sys, os, runpy
os.makedirs('.v2edit/mut', exist_ok=True)
spec = runpy.run_path(sys.argv[1])
T, M, tag = spec['T'], spec['M'], spec['TAG']
with open(f'.v2edit/mut/run-{tag}.sh','w') as sh:
    for (n, f, a, r, pat) in M:
        src = open(f).read()
        c = src.count(a)
        if c != 1:
            print(f"WARN {n}: anchor count {c}")
        open(f'.v2edit/mut/{n}.a','w').write(a)
        open(f'.v2edit/mut/{n}.r','w').write(r)
        sh.write(f'echo "== {n}"; mutate.sh {f} .v2edit/mut/{n}.a .v2edit/mut/{n}.r "{T}" "{pat}" 2>&1 | grep -E "FIRED|INERT|NOT-APPLIED|UNINFORMATIVE|UNDETERMINED|PRE-DIRTY|TREE-NOT-CLEAN" | head -1; echo "exit=${{PIPESTATUS[0]}}"\n')
