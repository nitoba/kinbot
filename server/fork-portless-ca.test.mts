// The proxy's CA (issue #88, second security review of #114): what counts as a name-constrained CA (read from the certificate's DER, with
// real openssl certificates), what the CA Kinbot makes may and may not sign, and which folders are trusted to hold portless's secrets.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { X509Certificate } from "node:crypto";
import { assertOwnDir, createConstrainedCa, nameConstrained, verifyCa } from "./fork-portless-ca.mts";

const hasOpenssl = spawnSync("/usr/bin/openssl", ["version"]).status === 0;
const skip = !hasOpenssl && "no openssl";
const roots: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kb-ca-test-"));
  roots.push(dir);
  return dir;
};
after(() => roots.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A self-signed `portless Local CA` with the extensions given, made by real openssl. */
function ca(dir: string, name: string, extensions: string[]) {
  const args = [
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-keyout",
    path.join(dir, `${name}.key`),
    "-out",
    path.join(dir, `${name}.pem`),
    "-days",
    "5",
    "-subj",
    "/CN=portless Local CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
  ];
  for (const extension of extensions) args.push("-addext", extension);
  const made = spawnSync("/usr/bin/openssl", args, { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  return readFileSync(path.join(dir, `${name}.pem`), "utf8");
}
const constrainedBy = (dir: string, name: string, list: string, critical = true) =>
  new X509Certificate(ca(dir, name, [`nameConstraints=${critical ? "critical," : ""}${list}`]));

test(
  "nameConstrained: only a CRITICAL constraint that permits localhost, .localhost and loopback addresses and nothing wider counts",
  { skip },
  () => {
    const dir = temp();
    const good =
      "permitted;DNS:localhost,permitted;DNS:.localhost,permitted;IP:127.0.0.0/255.0.0.0,permitted;IP:0:0:0:0:0:0:0:1/ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff";
    assert.equal(nameConstrained(constrainedBy(dir, "good", good)), true);
    assert.equal(nameConstrained(new X509Certificate(ca(dir, "none", []))), false, "no constraint at all");
    assert.equal(
      nameConstrained(constrainedBy(dir, "noncritical", good, false)),
      false,
      "not critical: a client may ignore it",
    );
    assert.equal(nameConstrained(constrainedBy(dir, "wide", `${good},permitted;DNS:com`)), false, "also permits .com");
    assert.equal(
      nameConstrained(constrainedBy(dir, "dnsonly", "permitted;DNS:localhost,permitted;DNS:.localhost")),
      false,
      "IP names unconstrained",
    );
    assert.equal(
      nameConstrained(
        constrainedBy(
          dir,
          "otherip",
          "permitted;DNS:localhost,permitted;DNS:.localhost,permitted;IP:10.0.0.0/255.0.0.0",
        ),
      ),
      false,
      "a non-loopback range",
    );
    assert.equal(
      nameConstrained(
        constrainedBy(
          dir,
          "wideip",
          "permitted;DNS:localhost,permitted;IP:127.0.0.0/255.0.0.0,permitted;IP:0.0.0.0/0.0.0.0",
        ),
      ),
      false,
      "every IPv4 address",
    );
    assert.equal(
      nameConstrained(constrainedBy(dir, "excluded", "excluded;DNS:example.com")),
      false,
      "an excluded list alone limits nothing",
    );
    assert.equal(
      nameConstrained(constrainedBy(dir, "other", "permitted;DNS:example.com,permitted;IP:127.0.0.0/255.0.0.0")),
      false,
      "another name",
    );
  },
);

test("verifyCa says whether the CA is constrained, and the CA Kinbot makes is", { skip }, () => {
  const dir = temp();
  assert.equal(verifyCa(ca(dir, "plain", [])).constrained, false);
  const stateDir = path.join(dir, "state");
  const made = createConstrainedCa(stateDir);
  const info = verifyCa(readFileSync(path.join(stateDir, "ca.pem"), "utf8"));
  assert.deepEqual([info.constrained, info.fingerprint], [true, made!.fingerprint]);
  assert.equal(createConstrainedCa(stateDir), null);
});

test(
  "what the CA Kinbot makes can sign kinbot.localhost, work.kinbot.localhost and 127.0.0.1, and nothing else: another site or another address is refused",
  { skip },
  () => {
    const dir = temp();
    const stateDir = path.join(dir, "state");
    createConstrainedCa(stateDir);
    const openssl = (...args: string[]) => spawnSync("/usr/bin/openssl", args, { cwd: dir, encoding: "utf8" });
    const leaf = (name: string, san: string) => {
      assert.equal(openssl("ecparam", "-genkey", "-name", "prime256v1", "-noout", "-out", `${name}.key`).status, 0);
      assert.equal(openssl("req", "-new", "-key", `${name}.key`, "-out", `${name}.csr`, "-subj", "/CN=x").status, 0);
      writeFileSync(path.join(dir, `${name}.ext`), `basicConstraints=CA:FALSE\nsubjectAltName=${san}\n`);
      assert.equal(
        openssl(
          "x509",
          "-req",
          "-in",
          `${name}.csr`,
          "-CA",
          path.join(stateDir, "ca.pem"),
          "-CAkey",
          path.join(stateDir, "ca-key.pem"),
          "-CAcreateserial",
          "-out",
          `${name}.pem`,
          "-days",
          "5",
          "-extfile",
          `${name}.ext`,
        ).status,
        0,
      );
      return openssl("verify", "-CAfile", path.join(stateDir, "ca.pem"), `${name}.pem`);
    };
    for (const [name, san] of [
      ["a", "DNS:kinbot.localhost"],
      ["b", "DNS:work.kinbot.localhost"],
      ["c", "DNS:localhost"],
      ["d", "IP:127.0.0.1"],
      ["e", "IP:0:0:0:0:0:0:0:1"],
    ] as const) {
      const result = leaf(name, san);
      assert.equal(result.status, 0, `${san}: ${result.stdout}${result.stderr}`);
    }
    for (const [name, san] of [
      ["f", "DNS:example.com"],
      ["g", "IP:10.0.0.5"],
      ["h", "IP:192.168.1.10"],
      ["i", "DNS:kinbot.localhost,DNS:example.com"],
      ["j", "IP:0:0:0:0:0:0:0:2"],
    ] as const) {
      const result = leaf(name, san);
      assert.notEqual(result.status, 0, `${san} must be refused`);
      assert.match(result.stdout + result.stderr, /permitted subtree violation/, san);
    }
  },
);

test("assertOwnDir: a folder that isn't there is fine; a link, a file, one open to others or one of another user is refused", () => {
  const dir = temp();
  const own = path.join(dir, "own");
  assertOwnDir(path.join(dir, "absent"));
  mkdirSync(own, { mode: 0o700 });
  assertOwnDir(own);
  symlinkSync(own, path.join(dir, "link"));
  assert.throws(() => assertOwnDir(path.join(dir, "link")), /is a link/);
  writeFileSync(path.join(dir, "file"), "x");
  assert.throws(() => assertOwnDir(path.join(dir, "file")), /isn't a folder/);
  const open = path.join(dir, "open");
  mkdirSync(open);
  chmodSync(open, 0o777);
  assert.throws(() => assertOwnDir(open), /can be written by other users/);
  chmodSync(open, 0o755);
  assertOwnDir(open);
  assert.throws(() => assertOwnDir(own, (process.getuid?.() ?? 0) + 1), /belongs to another user/);
});
