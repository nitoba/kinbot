#!/usr/bin/env node
// The bridge under its old name. An MCP entry written before the rename (Antigravity's or Pi's config, a script of the
// person's own) starts this path; it runs the same bridge. The gateway rewrites the entries it wrote (harness-bridge.mts),
// so this only matters for one nobody rewrote.
import "./kinbot-mcp-bridge.mts";
