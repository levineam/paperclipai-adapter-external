// Self-contained UI transcript parser for the External Agent adapter.
//
// CONTRACT (docs/adapters/adapter-ui-parser.md):
//   - Zero runtime imports. No DOM / Node APIs. No side effects. Deterministic.
//   - Never throw — fall back to a `stdout` entry for anything unrecognized.
//   - This file is compiled to dist/ui-parser.js and eval'd in a browser sandbox.
//
// The External Agent adapter produces wake-only output: it runs no model, so
// there is no rich transcript to parse. We classify the few wake/summary lines
// it can emit as `system`, and pass anything else through untouched.

// Local mirror of the relevant TranscriptEntry union (kept inline so this file
// has no imports). Matches @paperclipai/adapter-utils TranscriptEntry shapes.
type Entry =
  | { kind: "system"; ts: string; text: string }
  | { kind: "assistant"; ts: string; text: string }
  | { kind: "stderr"; ts: string; text: string }
  | { kind: "stdout"; ts: string; text: string };

export function parseStdoutLine(line: string, ts: string): Entry[] {
  try {
    const trimmed = line.trim();
    if (!trimmed) return [];

    // Wake / lifecycle markers emitted by the external adapter or its runner.
    // e.g. "external wake", "external wake → POST https://…"
    if (/^external wake\b/i.test(trimmed)) {
      return [{ kind: "system", ts, text: trimmed }];
    }

    // Common error shapes from a webhook worker streaming back to us.
    if (/^(error|err|fatal)\b[:\s]/i.test(trimmed)) {
      return [{ kind: "stderr", ts, text: trimmed }];
    }

    // Plain narration from an external worker.
    return [{ kind: "assistant", ts, text: trimmed }];
  } catch {
    // Error-tolerant: never crash the transcript.
    return [{ kind: "stdout", ts, text: line }];
  }
}
