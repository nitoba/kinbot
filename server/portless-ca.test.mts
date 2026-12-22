// The proxy's CA (issue #88, second security review of #114): what counts as a name-constrained CA (read from the certificate's DER, with
// real openssl certificates), what the CA Kinbot makes may and may not sign, and which folders are trusted to hold portless's secrets.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";

import path from "node:path";
import { after, test } from "node:test";
import { X509Certificate } from "node:crypto";
import {
  assertOwnDir,
  certExtensions,
  createConstrainedCa,
  nameConstrained,
  readVerifiedCa,
  verifyCa,
} from "./portless-ca.mts";
import { testDir } from "./testdirs.mts"; // (#84) Removed when the tests end

const BASE =
  "permitted;DNS:localhost,permitted;DNS:.localhost,permitted;IP:127.0.0.0/255.0.0.0,permitted;IP:0:0:0:0:0:0:0:1/ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff";
const MAIL = "permitted;email:localhost,permitted;email:.localhost,permitted;URI:localhost,permitted;URI:.localhost";
const hasOpenssl = spawnSync("/usr/bin/openssl", ["version"]).status === 0;
/** macOS's openssl is LibreSSL 3.3: its `verify` refuses a leaf its IP name constraint allows and takes no notice of the CA's key
 * usage, and its `req` refuses `-config /dev/null`. So only OpenSSL judges what a CA may sign. */
const verifies = String(spawnSync("/usr/bin/openssl", ["version"]).stdout).startsWith("OpenSSL");
const skipVerify = !verifies && "no OpenSSL that verifies name constraints";
const skip = !hasOpenssl && "no openssl";
const roots: string[] = [];
const temp = () => {
  const dir = testDir("kb-ca-test-");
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
    "-pkeyopt",
    "ec_param_enc:named_curve",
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
    const good = `${BASE},${MAIL}`;
    assert.equal(nameConstrained(constrainedBy(dir, "good", good)), true);
    assert.equal(
      nameConstrained(constrainedBy(dir, "nomail", BASE)),
      false,
      "e-mail and URI left unconstrained: a CA that can sign any e-mail address",
    );
    assert.equal(
      nameConstrained(constrainedBy(dir, "nouri", `${BASE},permitted;email:localhost`)),
      false,
      "URI left unconstrained",
    );
    assert.equal(
      nameConstrained(constrainedBy(dir, "wideemail", `${BASE},permitted;email:example.com,permitted;URI:localhost`)),
      false,
      "e-mail on another domain",
    );
    assert.equal(
      nameConstrained(constrainedBy(dir, "wideuri", `${BASE},permitted;email:localhost,permitted;URI:.example.com`)),
      false,
      "URIs on another domain",
    );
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
  assert.deepEqual([info.constrained, info.serverAuthOnly, info.fingerprint], [true, true, made!.fingerprint]);
  assert.equal(createConstrainedCa(stateDir), null);
});

test(
  "what the CA Kinbot makes can sign kinbot.localhost, work.kinbot.localhost and 127.0.0.1, and nothing else: another site or another address is refused",
  { skip: skipVerify },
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
  if (process.platform === "win32") return; // no mode bits and no user ids there
  const open = path.join(dir, "open");
  mkdirSync(open);
  chmodSync(open, 0o777);
  assert.throws(() => assertOwnDir(open), /can be written by other users/);
  chmodSync(open, 0o755);
  assertOwnDir(open);
  assert.throws(() => assertOwnDir(own, (process.getuid?.() ?? 0) + 1), /belongs to another user/);
});

// ---------- the second review's third round: a constraint that is only mentioned, duplicates, masks, EKU ----------

/** The DER bytes of the nameConstraints extension of a real constrained certificate: OID, critical flag, OCTET STRING with the subtrees. */
function constraintBytes(cert: X509Certificate): Buffer {
  const der = cert.raw;
  const oid = Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x1e]);
  const at = der.indexOf(oid);
  assert.ok(at > 0);
  // From the OID to the end of the OCTET STRING that follows the critical flag.
  const octet = at + oid.length + 3;
  assert.equal(der[octet], 0x04);
  const len = der[octet + 1];
  assert.ok(len < 0x80);
  return der.subarray(at, octet + 2 + len);
}

test(
  "a certificate that merely CONTAINS a name constraint (inside a private, non-critical extension) is not name-constrained, though it signs for any site",
  { skip },
  () => {
    const dir = temp();
    const real = constrainedBy(
      dir,
      "real",
      "permitted;DNS:localhost,permitted;DNS:.localhost,permitted;IP:127.0.0.0/255.0.0.0",
    );
    const hex = constraintBytes(real).toString("hex");
    const smuggled = ca(dir, "smuggle", [`1.3.6.1.4.1.99999.1=DER:${hex}`]);
    const cert = new X509Certificate(smuggled);
    assert.ok(
      cert.raw.includes(constraintBytes(real)),
      "the bytes are in the certificate, as the byte-search saw them",
    );
    assert.equal(nameConstrained(cert), false, "but they are the value of an extension that isn't nameConstraints");
    assert.equal(verifyCa(smuggled).constrained, false);
    // It really can sign for example.com: this is the certificate the check must not wave through.
    const key = path.join(dir, "smuggle.key");
    const run = (...args: string[]) => spawnSync("/usr/bin/openssl", args, { cwd: dir, encoding: "utf8" });
    assert.equal(run("ecparam", "-genkey", "-name", "prime256v1", "-noout", "-out", "leaf.key").status, 0);
    assert.equal(run("req", "-new", "-key", "leaf.key", "-out", "leaf.csr", "-subj", "/CN=www.example.com").status, 0);
    writeFileSync(path.join(dir, "leaf.ext"), "basicConstraints=CA:FALSE\nsubjectAltName=DNS:www.example.com\n");
    assert.equal(
      run(
        "x509",
        "-req",
        "-in",
        "leaf.csr",
        "-CA",
        "smuggle.pem",
        "-CAkey",
        key,
        "-CAcreateserial",
        "-out",
        "leaf.pem",
        "-days",
        "5",
        "-extfile",
        "leaf.ext",
      ).status,
      0,
    );
    assert.equal(
      run("verify", "-CAfile", "smuggle.pem", "leaf.pem").status,
      0,
      "openssl accepts it: the CA is not constrained",
    );
  },
);

test(
  "certExtensions walks the certificate: OIDs are compared per Extension, in order, with their critical flag",
  { skip },
  () => {
    const dir = temp();
    const cert = constrainedBy(dir, "c", "permitted;DNS:localhost,permitted;IP:127.0.0.0/255.0.0.0");
    const extensions = certExtensions(cert.raw)!;
    const byOid = Object.fromEntries(extensions.map((e) => [e.oid, e.critical]));
    assert.equal(byOid["551d1e"], true, "nameConstraints, critical");
    assert.equal(byOid["551d13"], true, "basicConstraints, critical");
    assert.equal(certExtensions(Buffer.from("nonsense")), null);
    assert.deepEqual(
      certExtensions(new X509Certificate(ca(dir, "plain", [])).raw)!.some((e) => e.oid === "551d1e"),
      false,
    );
  },
);

/** A DER element: tag, length, content. */
const der = (tag: number, ...content: Buffer[]) => {
  const body = Buffer.concat(content);
  assert.ok(body.length < 0x80);
  return Buffer.concat([Buffer.from([tag, body.length]), body]);
};
const extension = (oid: number[], value: Buffer, critical = false) =>
  der(0x30, der(0x06, Buffer.from(oid)), ...(critical ? [der(0x01, Buffer.from([0xff]))] : []), der(0x04, value));

test("a certificate that repeats an extension is not name-constrained, and an extension list of the wrong shape reads as nothing", () => {
  const cn = [0x55, 0x1d, 0x13]; // basicConstraints, twice
  const dup = der(0x30, der(0x30, der(0xa3, der(0x30, extension(cn, der(0x30)), extension(cn, der(0x30))))));
  const exts = certExtensions(dup)!;
  assert.equal(exts.length, 2);
  assert.equal(new Set(exts.map((e) => e.oid)).size, 1, "the same OID twice");
  // A truncated element, an extension with a stray third part and a non-OID first part all read as null.
  assert.equal(certExtensions(dup.subarray(0, dup.length - 1)), null);
  const stray = der(0x30, der(0x30, der(0xa3, der(0x30, der(0x30, der(0x06, Buffer.from(cn)), der(0x04), der(0x04))))));
  assert.equal(certExtensions(stray), null);
  const notOid = der(0x30, der(0x30, der(0xa3, der(0x30, der(0x30, der(0x04, Buffer.from(cn)), der(0x04))))));
  assert.equal(certExtensions(notOid), null);
});

test("a loopback IP constraint needs a prefix mask: a mask with a hole in it doesn't count", { skip }, () => {
  const dir = temp();
  const base = `permitted;DNS:localhost,permitted;DNS:.localhost,${MAIL}`;
  assert.equal(nameConstrained(constrainedBy(dir, "ok", `${base},permitted;IP:127.0.0.0/255.0.0.0`)), true);
  assert.equal(
    nameConstrained(constrainedBy(dir, "host", `${base},permitted;IP:127.0.0.1/255.255.255.255`)),
    true,
    "a narrower prefix is inside loopback",
  );
  assert.equal(
    nameConstrained(constrainedBy(dir, "hole", `${base},permitted;IP:127.0.0.0/255.0.255.0`)),
    false,
    "255.0.255.0 is not a prefix",
  );
  assert.equal(nameConstrained(constrainedBy(dir, "hole2", `${base},permitted;IP:127.0.0.0/255.254.255.0`)), false);
});

test(
  "the CA Kinbot makes may only be used for TLS servers (extendedKeyUsage serverAuth), so it can't sign S/MIME, and server certificates still verify for that purpose",
  { skip: skipVerify },
  () => {
    const dir = temp();
    const stateDir = path.join(dir, "state");
    createConstrainedCa(stateDir);
    const text = spawnSync("/usr/bin/openssl", ["x509", "-in", path.join(stateDir, "ca.pem"), "-noout", "-text"], {
      encoding: "utf8",
    }).stdout;
    assert.match(text, /Extended Key Usage:\s+TLS Web Server Authentication/);
    const run = (...args: string[]) => spawnSync("/usr/bin/openssl", args, { cwd: dir, encoding: "utf8" });
    const leaf = (name: string, eku: string) => {
      assert.equal(run("ecparam", "-genkey", "-name", "prime256v1", "-noout", "-out", `${name}.key`).status, 0);
      assert.equal(run("req", "-new", "-key", `${name}.key`, "-out", `${name}.csr`, "-subj", `/CN=${name}`).status, 0);
      // The leaf certificates portless makes: serverAuth.
      writeFileSync(
        path.join(dir, `${name}.ext`),
        `basicConstraints=CA:FALSE\nextendedKeyUsage=${eku}\nsubjectAltName=DNS:kinbot.localhost\n`,
      );
      assert.equal(
        run(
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
      return (purpose: string) =>
        run("verify", "-purpose", purpose, "-CAfile", path.join(stateDir, "ca.pem"), `${name}.pem`);
    };
    assert.equal(
      leaf("web", "serverAuth")("sslserver").status,
      0,
      "a TLS server certificate verifies for the purpose it is made for",
    );
    assert.notEqual(
      leaf("mail", "emailProtection")("smimesign").status,
      0,
      "an S/MIME certificate under it is refused",
    );
  },
);

test("verifyCa reports serverAuthOnly: the CA's key usage is TLS servers and nothing else", { skip }, () => {
  const dir = temp();
  assert.equal(verifyCa(ca(dir, "none", [])).serverAuthOnly, false, "no extended key usage: any purpose");
  assert.equal(verifyCa(ca(dir, "server", ["extendedKeyUsage=serverAuth"])).serverAuthOnly, true);
  assert.equal(
    verifyCa(ca(dir, "both", ["extendedKeyUsage=serverAuth,clientAuth"])).serverAuthOnly,
    false,
    "client authentication too",
  );
  assert.equal(verifyCa(ca(dir, "mail", ["extendedKeyUsage=emailProtection"])).serverAuthOnly, false, "S/MIME");
  const stateDir = path.join(dir, "state");
  createConstrainedCa(stateDir);
  const info = readVerifiedCa(stateDir).info;
  assert.deepEqual([info.constrained, info.serverAuthOnly], [true, true]);
});

test(
  "the CA Kinbot makes is created from memory: the certificate returned is the file's bytes, files are never overwritten, and the key is private",
  { skip },
  () => {
    const dir = temp();
    const stateDir = path.join(dir, "state");
    const made = createConstrainedCa(stateDir)!;
    assert.equal(readFileSync(path.join(stateDir, "ca.pem"), "utf8"), made.pem);
    assert.equal(verifyCa(made.pem).fingerprint, made.fingerprint);
    assert.equal(statSync(path.join(stateDir, "ca-key.pem")).mode & 0o777, 0o600);
    assert.equal(
      readdirSync(stateDir).toSorted().join(","),
      "ca-key.pem,ca.pem",
      "no request, config or temporary file left in the folder",
    );
    // A swap afterwards doesn't change what Kinbot holds.
    writeFileSync(path.join(stateDir, "ca.pem"), "planted");
    assert.equal(verifyCa(made.pem).fingerprint, made.fingerprint);
    assert.equal(createConstrainedCa(stateDir), null, "and a folder that has files is never written into");
    assert.equal(readFileSync(path.join(stateDir, "ca.pem"), "utf8"), "planted");
  },
);

test(
  "a key swapped for another one fails closed: the proxy signs its certificate with it, and that certificate doesn't chain to the CA that was made",
  { skip: skipVerify },
  () => {
    const dir = temp();
    const stateDir = path.join(dir, "state");
    createConstrainedCa(stateDir);
    const run = (...args: string[]) => spawnSync("/usr/bin/openssl", args, { cwd: dir, encoding: "utf8" });
    // The attacker's key (and CA) sign the proxy's certificate, as portless does with the key it finds in the folder.
    assert.equal(
      run(
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-pkeyopt",
        "ec_param_enc:named_curve",
        "-nodes",
        "-keyout",
        "p.key",
        "-out",
        "p.pem",
        "-days",
        "5",
        "-config",
        "/dev/null",
        "-subj",
        "/CN=portless Local CA",
        "-addext",
        "basicConstraints=critical,CA:TRUE",
      ).status,
      0,
    );
    assert.equal(run("ecparam", "-genkey", "-name", "prime256v1", "-noout", "-out", "s.key").status, 0);
    assert.equal(run("req", "-new", "-key", "s.key", "-out", "s.csr", "-subj", "/CN=localhost").status, 0);
    writeFileSync(path.join(dir, "s.ext"), "basicConstraints=CA:FALSE\nsubjectAltName=DNS:kinbot.localhost\n");
    assert.equal(
      run(
        "x509",
        "-req",
        "-in",
        "s.csr",
        "-CA",
        "p.pem",
        "-CAkey",
        "p.key",
        "-CAcreateserial",
        "-out",
        path.join(stateDir, "server.pem"),
        "-days",
        "5",
        "-extfile",
        "s.ext",
      ).status,
      0,
    );
    assert.throws(() => readVerifiedCa(stateDir), /the proxy's certificate wasn't made by this CA/);
  },
);
