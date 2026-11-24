// A run's own record: `<run folder>/journal.jsonl`, one JSON object per line, append only. Each
// line has `seq` (from 1, no gaps), `t` (ISO time) and `type`. The inbox reads this file; nothing
// is posted to it line by line.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export type Line = { seq: number; t: string; type: string; [k: string]: unknown }

export const JOURNAL_FILE = 'journal.jsonl'

// The whole lines of a journal. Text after the last newline is a write still in progress, or one
// that was cut short, and is not a line. A line that is not JSON or has no `seq` is skipped.
export function readJournal(text: string): Line[] {
  const out: Line[] = []
  const lines = text.split('\n')
  for (const line of lines.slice(0, -1)) {
    if (!line.trim()) continue
    try {
      const v: unknown = JSON.parse(line)
      if (v !== null && typeof v === 'object' && Number.isInteger((v as Line).seq)) out.push(v as Line)
    } catch {
      // Torn or damaged: not a line.
    }
  }
  return out
}

// The whole lines of a journal, and how much of it is missing: `damaged` counts the lines that
// cannot be read (not JSON, or with no `seq`) with any text after the last newline, and the line
// numbers absent between 1 and the highest read. A journal with any is an incomplete history.
export function readJournalChecked(text: string): { lines: Line[]; damaged: number; missing: number } {
  const lines = readJournal(text)
  const parts = text.split('\n')
  const written = parts.slice(0, -1).filter((l) => l.trim()).length + (parts.at(-1)?.trim() ? 1 : 0)
  const seqs = new Set(lines.map((l) => l.seq))
  const top = lines.reduce((m, l) => Math.max(m, l.seq), 0)
  let missing = 0
  for (let n = 1; n <= top; n++) if (!seqs.has(n)) missing += 1
  return { lines, damaged: written - lines.length, missing }
}

export class Journal {
  file: string
  seq: number
  // Called after each line is on disk.
  onWrite: ((line: Line) => void) | null = null

  // Set once this journal has written its run's last line.
  closed = false
  // Set when a write failed: what it left may be part of a line, so the next write starts on a
  // line of its own. An empty line is skipped by every reader.
  private torn = false

  // Opens the journal in a run folder, making the folder if need be. A last line cut short by a
  // write that died is closed with a newline, so the torn bytes are a line every reader skips and
  // the next line is whole. The numbers go on from the last whole line. A journal that already has
  // its run's last line stays closed.
  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true })
    this.file = path.join(dir, JOURNAL_FILE)
    this.seq = 0
    if (!fs.existsSync(this.file)) return
    let text = fs.readFileSync(this.file, 'utf8')
    if (text.length > 0 && !text.endsWith('\n')) {
      fs.appendFileSync(this.file, '\n')
      text += '\n'
    }
    for (const line of readJournal(text)) {
      if (line.seq > this.seq) this.seq = line.seq
      if (line.type === 'run_end') this.closed = true
    }
  }

  // `run_end` is the last line. A child workflow the script left going when the run was ended can
  // still log or end after it: that is not written. A number is used only once its line is on
  // disk, so a write that fails leaves no gap for the inbox to stop at.
  write(type: string, data: Record<string, unknown> = {}): Line {
    if (this.closed) return { seq: this.seq, t: new Date().toISOString(), type, ...data }
    const line: Line = { seq: this.seq + 1, t: new Date().toISOString(), type, ...data }
    const text = `${this.torn ? '\n' : ''}${JSON.stringify(line)}\n`
    try {
      this.append(text)
    } catch (e) {
      this.torn = true
      throw e
    }
    this.torn = false
    this.seq = line.seq
    if (type === 'run_end') this.closed = true
    this.onWrite?.(line)
    return line
  }

  // The one place bytes reach the file. A test may replace it to make a write fail.
  append(text: string): void {
    fs.appendFileSync(this.file, text)
  }
}

// One call's identity: where in the run it sits, its label, its exact prompt, and which repeat of
// that label and prompt it is. The trail carries each child workflow's ordinal, so two runs of the
// same child script do not share keys.
export const keyOf = (trail: string, label: string, prompt: string, nth: number): string =>
  createHash('sha256').update([trail, label, prompt, String(nth)].join('\u0000')).digest('hex').slice(0, 32)

export const hashOf = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex').slice(0, 16)
