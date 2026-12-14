import type { ProviderEvent } from "./events.ts";

// Host output is decoded UTF-8. CLI-specific handling starts only at a complete JSON frame.
export async function* parseNdjson<Frame, Event = ProviderEvent>(
  chunks: AsyncIterable<string> | Iterable<string>,
  parse: (frame: Frame) => Event[],
): AsyncGenerator<Event> {
  let pending = "";
  for await (const chunk of chunks) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop()!;
    for (const line of lines) {
      if (line.trim()) yield* parse(JSON.parse(line));
    }
  }
  if (pending.trim()) yield* parse(JSON.parse(pending));
}
