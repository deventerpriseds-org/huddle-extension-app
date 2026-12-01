p='src/features/huddle/lib/trinnex/library.server.ts'
s=open(p).read()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt, (a, s.count(a))
    s=s.replace(a,b)
rep('''  /** False when the owner's email aliases could not be resolved, so a meeting's absence is NOT proof it is gone. */
  meetingsChecked: boolean;
}''','''  /** False when the owner's email aliases could not be resolved, so a meeting's absence is NOT proof it is gone. */
  meetingsChecked: boolean;
  /** Memory v2 (Q3 relabel, AC-W16): each LIVE source's CURRENT speaker map (original label -> person), read in the
   *  same statement, so search shows a re-mapped speaker without re-ingesting anything. */
  speakerMaps?: Map<string, Record<string, string>>;
}''')
rep('''    parts.push(`SELECT 'trinnex:upload:' || id::text AS k, status, updated_at FROM trinnex.library_items''',
'''    parts.push(`SELECT 'trinnex:upload:' || id::text AS k, status, updated_at, speaker_map FROM trinnex.library_items''')
rep('''    parts.push(`SELECT 'trinnex:meeting:' || meeting_id AS k, 'live'::text AS status, updated_at FROM chat.fireflies_meetings''',
'''    parts.push(`SELECT 'trinnex:meeting:' || meeting_id AS k, 'live'::text AS status, updated_at, speaker_map FROM chat.fireflies_meetings''')
rep('''export type LiveRow = { k: string; status: string; updated_at: Date | string | null };''',
'''export type LiveRow = { k: string; status: string; updated_at: Date | string | null; speaker_map?: unknown };''')
rep('''    } else out.live.add(row.k);
  }
  return out;''','''    } else {
      out.live.add(row.k);
      // Memory v2: the live source's CURRENT speaker map (own string entries only; anything else is ignored).
      const m = row.speaker_map;
      if (m && typeof m === "object" && !Array.isArray(m)) {
        const clean: Record<string, string> = Object.create(null);
        for (const [k, v] of Object.entries(m as Record<string, unknown>)) if (typeof v === "string" && v.trim()) clean[k] = v.trim();
        (out.speakerMaps ??= new Map()).set(row.k, clean);
      }
    }
  }
  return out;''')
open(p,'w').write(s)

p='src/features/huddle/lib/trinnex/memory.server.ts'
s=open(p).read()
rep('''export interface LiveSources {
  live: Set<string>;
  removingSince: Map<string, number>;
  meetingsChecked: boolean;
}''','''export interface LiveSources {
  live: Set<string>;
  removingSince: Map<string, number>;
  meetingsChecked: boolean;
  /** Memory v2 (Q3 relabel): each live source's CURRENT speaker map, when the lookup returned one. */
  speakerMaps?: Map<string, Record<string, string>>;
}''')
open(p,'w').write(s)
