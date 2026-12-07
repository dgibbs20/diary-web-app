// Proves the CSP handling (vite.config.ts, cspForApiBase):
//   - production build: the CSP meta tag in dist/public/index.html is
//     byte-for-byte the one in client/index.html;
//   - preview build (VERCEL_ENV=preview): connect-src allows exactly the
//     staging API, nothing else in the tag changes.
// Usage: node scripts/check-csp.mjs   (runs two builds into a temp folder)
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const vite = path.join(root, "node_modules", ".bin", "vite");
const cspTag = html => {
  const m = html.match(/<meta http-equiv="Content-Security-Policy"[^>]*\/>/g);
  if (!m || m.length !== 1) throw new Error(`expected one CSP meta tag, found ${m ? m.length : 0}`);
  return m[0];
};
const source = cspTag(readFileSync(path.join(root, "client", "index.html"), "utf8"));

function build(extraEnv) {
  const out = mkdtempSync(path.join(tmpdir(), "csp-check-"));
  const env = { ...process.env, ...extraEnv };
  delete env.VITE_API_BASE;
  if (!("VERCEL_ENV" in extraEnv)) delete env.VERCEL_ENV;
  execFileSync(vite, ["build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], { cwd: root, env, stdio: "inherit" });
  const tag = cspTag(readFileSync(path.join(out, "index.html"), "utf8"));
  rmSync(out, { recursive: true, force: true });
  return tag;
}

let failed = false;
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) failed = true; };

for (const [label, env] of [["local build (no VERCEL_ENV)", {}], ["Vercel production build", { VERCEL_ENV: "production" }]]) {
  check(build(env) === source, `${label}: CSP tag identical to client/index.html`);
}
const preview = build({ VERCEL_ENV: "preview" });
check(preview.includes("connect-src 'self' https://api-staging.diary.gmxquantum.com;"), "preview build: connect-src allows the staging API");
check(!preview.includes("https://api.diary.gmxquantum.com"), "preview build: production API not allowed");
check(preview === source.replace("https://api.diary.gmxquantum.com", "https://api-staging.diary.gmxquantum.com"),
  "preview build: nothing else in the CSP tag changed");
process.exit(failed ? 1 : 0);
