// The Windows bundle's build scripts, the installer and the workflows can't run here (no PowerShell, Inno Setup or
// Actions), so their text is pinned instead (docs/design/BUN.md, slice 6). What matters: a build with no new option
// is the Node bundle it always was, and the Bun build only adds a path next to it. The launcher's own behavior is
// tested in Go (windows/launcher/forkruntime and fork_runtime_test.go).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");

const bundle = read("windows/build-bundle.ps1");
const installerScript = read("windows/build-installer.ps1");
const iss = read("windows/installer.iss");
const release = read(".github/workflows/release.yml");
const launcherWorkflow = read(".github/workflows/windows-launcher.yml");
const readmeTxt = read("windows/README.txt");

// The text between two markers, so a check can look at one branch of a script.
const between = (text: string, from: string, to: string) => {
  const start = text.indexOf(from);
  assert.notEqual(start, -1, `${from} is in the text`);
  const end = text.indexOf(to, start + from.length);
  assert.notEqual(end, -1, `${to} follows ${from}`);
  return text.slice(start, end);
};

test("build-bundle.ps1: with no option the bundle ships runtime\\node.exe, copied the way it always was", () => {
  assert.ok(bundle.includes('[ValidateSet("node", "bun")][string]$Runtime = "node"'), "Node is the default");
  const copies = bundle.match(/^\s*Copy-Item \$\w+Exe \(Join-Path \$bundle "runtime\\[^"]+"\) -Force$/gm);
  assert.deepEqual(
    copies?.map((line) => line.trim()),
    [
      'Copy-Item $BunExe (Join-Path $bundle "runtime\\bun.exe") -Force',
      'Copy-Item $NodeExe (Join-Path $bundle "runtime\\node.exe") -Force',
    ],
    "the only two places a runtime is copied into the bundle",
  );
  const node = between(bundle, "} else {\n  Copy-Item $NodeExe", "}\n& (Join-Path $PSScriptRoot");
  assert.ok(!/bun/i.test(node.replace(/\$bundle/g, "")), "the Node branch never mentions Bun");
  assert.ok(
    bundle.includes('if ($Runtime -eq "node" -and -not $NodeExe) {'),
    "the node.exe lookup is a Node-only step",
  );
});

test("build-bundle.ps1: a Bun bundle ships bun.exe and no node.exe, and refuses the other runtime's path", () => {
  const bun = between(bundle, 'if ($Runtime -eq "bun") {\n  # fork: only bun.exe', "} else {");
  assert.ok(bun.includes('"runtime\\bun.exe"'));
  assert.ok(!bun.includes("node.exe"), "a Bun bundle carries no node.exe");
  assert.ok(bundle.includes('if ($Runtime -eq "bun" -and $NodeExe) { throw'));
  assert.ok(bundle.includes('if ($Runtime -eq "node" -and $BunExe) { throw'));
});

test("build-bundle.ps1: the README.txt of a Bun bundle is rewritten from sentences that README.txt still has", () => {
  for (const marker of ["Node.js is included in", "bundled Node)", "runtime\\node.exe app\\"]) {
    assert.ok(readmeTxt.includes(marker), `README.txt has "${marker}"`);
    assert.ok(bundle.includes(`"${marker}"`), `build-bundle.ps1 swaps "${marker}"`);
  }
});

test("build-installer.ps1: a Node build calls build-bundle.ps1 with only -OutDir, as it always did", () => {
  assert.ok(installerScript.includes("$bundleArgs = @{ OutDir = $OutDir }"));
  assert.ok(
    installerScript.includes(
      'if ($Runtime -eq "bun") { $bundleArgs.Runtime = "bun"; if ($BunExe) { $bundleArgs.BunExe = $BunExe } }',
    ),
    "Runtime and BunExe are added only for Bun",
  );
  assert.ok(installerScript.includes('[ValidateSet("node", "bun")][string]$Runtime = "node"'));
});

test("installer.iss: the installer stops a gateway on either runtime and replaces the runtime folder whole", () => {
  assert.ok(iss.includes('/FI "IMAGENAME eq node.exe"'), "the Node filter is kept");
  assert.ok(iss.includes('/FI "IMAGENAME eq bun.exe"'), "and Bun's is added");
  assert.equal(iss.match(/^Type: filesandordirs; Name: "\{app\}\\runtime"$/gm)?.length, 2, "install and uninstall");
  assert.ok(iss.includes("OutputBaseFilename=Threebot-Setup-{#MyAppVersion}"), "the installer keeps its name");
});

for (const [name, text] of [
  ["release.yml", release],
  ["windows-launcher.yml", launcherWorkflow],
] as const) {
  test(`${name}: the Windows job builds node and bun, and the node leg is the job it was`, () => {
    assert.ok(text.includes("runtime: [node, bun]"), "a matrix of the two runtimes");
    assert.ok(text.includes("fail-fast: false"), "a Bun failure does not cancel the Node leg");
    assert.ok(text.includes("continue-on-error: ${{ matrix.runtime == 'bun' }}"), "only the Bun leg may fail");
    assert.match(
      text,
      /name: \$\{\{ matrix\.runtime == 'node' && '(release-windows|installer)' \|\| format\(/,
      "the Node leg keeps its name",
    );
    // The Node pin stays, and only the Node leg installs Node: a Bun bundle carries no node.exe.
    assert.match(
      text,
      /- uses: actions\/setup-node@[0-9a-f]{40} # v5\.0\.0\n\s+if: matrix\.runtime == 'node'[^\n]*\n\s+with:\n\s+# This node\.exe ships inside the bundle and the installer: pin it\.\n\s+node-version: 24\.22\.3/,
    );
    assert.ok(text.includes("bun-version: 1.4.4"), "the Bun that is bundled is pinned");
    assert.ok(text.includes("build-installer.ps1 -Runtime ${{ matrix.runtime }}"));
  });
}

test("release.yml: only the Node leg uploads release assets; the Bun build stays a workflow artifact", () => {
  const upload = between(release, "- name: Upload the Windows assets to the release", "run: |");
  assert.ok(upload.includes("if: matrix.runtime == 'node'"));
  assert.equal(release.match(/gh release upload "/g)?.length, 1, "one upload, for the Node build");
  const bun = between(
    release,
    "- name: Keep the Bun build as a workflow artifact",
    "- name: Upload the Windows assets",
  );
  assert.ok(bun.includes("if: matrix.runtime == 'bun'"));
  assert.ok(bun.includes("uses: actions/upload-artifact@"));
});
