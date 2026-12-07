// fork: THREEBOT_HOME/.env, read the way install.sh reads it: `KEY=value`, `KEY="value"` or `KEY='value'`, and a
// ` # comment` after the value is not part of it (dotenv's rule). Before, `T3_URL="http://…"  # note` reached the gateway
// whole and every T3 call failed with an invalid URL while the installer, which drops the comment, found T3 fine.
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const quoted = m[2].match(/^(['"])(.*?)\1(?:\s+#.*)?$/);
    out[m[1]] = quoted ? quoted[2] : m[2].replace(/\s+#.*$/, "");
  }
  return out;
}
