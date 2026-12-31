import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
const caddyfile = await readFile(new URL("../../Caddyfile", import.meta.url), "utf8");

test("the production CSP allows exactly the inline theme script", () => {
  const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)];
  assert.equal(inline.length, 1, "index.html may only contain the theme script inline; move anything else into a module");
  const hash = `'sha256-${createHash("sha256").update(inline[0][1]).digest("base64")}'`;
  const policy = caddyfile.match(/Content-Security-Policy "([^"]+)"/)?.[1];
  assert.ok(policy, "Caddyfile must send a Content-Security-Policy for the web app");
  const scripts = policy.split(";").map((part) => part.trim()).find((part) => part.startsWith("script-src"));
  assert.equal(scripts, `script-src 'self' ${hash}`, "Update the script-src hash in the Caddyfile after editing the inline script in index.html");
});
