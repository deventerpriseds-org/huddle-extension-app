import os, json
os.makedirs('.v2edit/mut', exist_ok=True)
T = "bun test scripts/trinnex-memory-v2.test.ts"
M = [
 ("m1", "src/features/huddle/lib/rag/triples.server.ts",
  '"Skip ephemeral chit-chat. Normalize subjects',
  '"Skip ephemeral chit-chat! Normalize subjects',
  "FAIL W1 personal extractor request bodies are byte-identical"),
 ("m2", "src/features/huddle/lib/trinnex/work-facts.ts",
  '  if (!isWorkCategory(raw.category)) return "category";\n  const category = raw.category;',
  '  const category = (isWorkCategory(raw.category) ? raw.category : "decision") as WorkFactCategory;',
  "FAIL W6 a fact with an unknown or missing category is dropped"),
 ("m3", "src/features/huddle/lib/trinnex/work-facts.ts",
  '  if (!objectSupported(object, ctx.passageText)) return "unsupported";',
  '',
  "FAIL W10 a fact whose object the passage does not support is dropped"),
 ("m4", "src/features/huddle/lib/trinnex/work-facts.ts",
  '  if (PERSONAL_DETAIL_RE.test(`${subject} ${predicateRaw} ${object}`)) return "personal";',
  '',
  "FAIL W12 personal health and family details are never stored"),
 ("m5", "src/features/huddle/lib/trinnex/work-facts.ts",
  '    subject = ctx.speakerLabel.trim();',
  '',
  "FAIL W14 a first-person fact is stored against the label"),
 ("m6", "src/features/huddle/lib/trinnex/work-facts.ts",
  '    if (guessed) return "guessed_name";',
  '',
  "FAIL W14 a first-person fact is stored against the label"),
 ("m7", "src/features/huddle/lib/trinnex/work-facts.ts",
  '    object = `${object} (said ${ctx.sourceDate})`;',
  '',
  "FAIL W8 a relative deadline keeps the MEETING date"),
 ("m8", "src/features/huddle/lib/trinnex/memory.server.ts",
  '      speakerLabel: w.speakerLabel,\n      sourceDate: day,',
  '      speakerLabel: null,\n      sourceDate: day,',
  "FAIL W13 the extractor receives the passage's ORIGINAL speaker label"),
 ("m9", "src/features/huddle/lib/rag/triples.server.ts",
  '  const safe = text.replace(/<(\\/?)passage>/gi, "&lt;$1passage>");',
  '  const safe = text;',
  "FAIL W51 the passage is delimited as data"),
 ("m10", "src/features/huddle/lib/trinnex/library-core.ts",
  '    if (last && last.speaker === speaker && sameLabel && last.text.length',
  '    if (last && last.speaker === speaker && last.text.length',
  "FAIL W57 an uploaded VTT keeps the ORIGINAL label"),
 ("m11", "src/features/huddle/lib/trinnex/memory.server.ts",
  'import { extractWorkFactsDetailed as realExtractTriples, type WorkFactContext } from "../rag/triples.server";',
  'import { extractTriplesDetailed as realExtractTriples, type WorkFactContext } from "../rag/triples.server";',
  "FAIL W4 a Trinnex ingest sends the WORK prompt"),
]
out = []
for (n, f, a, r, pat) in M:
    open(f'.v2edit/mut/{n}.a','w').write(a)
    open(f'.v2edit/mut/{n}.r','w').write(r)
    out.append([n, f, pat])
json.dump(out, open('.v2edit/mut/list.json','w'))
with open('.v2edit/mut/run.sh','w') as sh:
    for n, f, pat in out:
        sh.write(f'echo "== {n}"; mutate.sh {f} .v2edit/mut/{n}.a .v2edit/mut/{n}.r "{T}" "{pat}" 2>&1 | grep -E "^(FIRED|INERT|NOT-APPLIED|UNINFORMATIVE|PRE-DIRTY|TREE-NOT-CLEAN|CONTROL|  *verdict|RESULT)|FIRED|INERT|NOT-APPLIED" | tail -3; echo "exit=${{PIPESTATUS[0]}}"\n')
