p='src/features/huddle/lib/trinnex/library-core.ts'
s=open(p).read()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt, (a, s.count(a))
    s=s.replace(a,b)
rep('''export interface Segment {
  text: string;
  speaker?: string | null;''','''export interface Segment {
  text: string;
  speaker?: string | null;
  /** Memory v2 (AC-W57): the ORIGINAL cue label when `speaker` is a MAPPED person ("Speaker 2" -> "Pat"). Facts are
   *  extracted against the label and displayed through the item's current speaker_map at read time. */
  speakerLabel?: string | null;''')
rep('''    const speaker = (typeof mapped === "string" ? mapped.trim() : "") || label;
    const last = out[out.length - 1];
    if (last && last.speaker === speaker && last.text.length + c.text.length + 1 <= PASSAGE_MAX_CHARS) {
      last.text += `\\n${c.text}`;
      continue;
    }
    out.push({ text: c.text, speaker, at: formatTimestamp(c.start) });''','''    const speaker = (typeof mapped === "string" ? mapped.trim() : "") || label;
    const last = out[out.length - 1];
    // Memory v2: a turn is one (person, ORIGINAL label) run, so two labels mapped to one person keep their own label.
    const sameLabel = (last?.speakerLabel ?? last?.speaker) === label;
    if (last && last.speaker === speaker && sameLabel && last.text.length + c.text.length + 1 <= PASSAGE_MAX_CHARS) {
      last.text += `\\n${c.text}`;
      continue;
    }
    out.push(speaker !== label ? { text: c.text, speaker, speakerLabel: label, at: formatTimestamp(c.start) } : { text: c.text, speaker, at: formatTimestamp(c.start) });''')
open(p,'w').write(s)
p='scripts/trinnex-library.test.ts'
s=open(p).read()
rep('''    expect(turns[0]).toEqual({ text: "Test-hello from one\\nstill one", speaker: "Michael R.", at: "0:01" });''',
'''    // Memory v2 (AC-W57): a mapped turn also carries its ORIGINAL label.
    expect(turns[0]).toEqual({ text: "Test-hello from one\\nstill one", speaker: "Michael R.", speakerLabel: "Speaker 1", at: "0:01" });''')
open(p,'w').write(s)
