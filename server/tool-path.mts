// How Executor writes the path of an app's tool, read the way it reads it: by the gate (tool-gate.mts) and the receipt.

/** `tools.gmail.api.send`, `tools["gmail"].send` or `gmail.send` as its app and tool; null for anything else (Executor's `canonical`). */
export function parseToolPath(path: unknown): { app: string; tool: string } | null {
  if (typeof path !== "string" || path.length > 600) return null;
  const trimmed = path.trim();
  let segments: string[] = [];
  if (trimmed.startsWith("tools.") || trimmed.startsWith("tools[")) {
    const member = /^(?:\.([A-Za-z0-9_$][\w$-]*)|\[("(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")\])/;
    for (let rest = trimmed.slice(5); rest !== "";) {
      const found = member.exec(rest);
      if (!found) return null;
      segments.push(found[1] ?? String(JSON.parse(found[2]!)));
      rest = rest.slice(found[0].length);
    }
    segments = segments.join(".").split(".");
  } else if (/^[A-Za-z0-9_$%-]+(\.[A-Za-z0-9_$%-]+)+$/.test(trimmed)) segments = trimmed.split(".");
  if (segments.length < 2 || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(segments[0]!)) return null;
  // Executor writes its reserved names and "%" escaped in a path (`toolPath`); the app's tool is by its own name.
  const reserved = ["__proto__", "prototype", "constructor"];
  const tool = segments
    .slice(1)
    .map((part) =>
      part === "%00"
        ? ""
        : part.startsWith("%") && reserved.includes(part.slice(1))
          ? part.slice(1)
          : part.replaceAll("%25", "%"),
    )
    .join(".");
  return tool ? { app: segments[0]!, tool } : null;
}
