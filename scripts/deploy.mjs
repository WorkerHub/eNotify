import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const pkgPath = path.join(rootDir, "package.json");
const workerDir = path.join(rootDir, "worker");
const wranglerPath = path.join(workerDir, "wrangler.toml");

const version = JSON.parse(readFileSync(pkgPath, "utf8")).version;
const wranglerToml = readFileSync(wranglerPath, "utf8");

const unresolved = wranglerToml.match(/[A-Z0-9_]+_PLACEHOLDER/g);
if (unresolved) {
  console.error(
    `Cannot deploy: worker/wrangler.toml still contains placeholders (${[...new Set(unresolved)].join(", ")}). Replace them or deploy via GitHub Actions.`,
  );
  process.exit(1);
}

execFileSync(
  "pnpm",
  ["exec", "wrangler", "deploy", "--define", `APP_VERSION:'${version}'`],
  { cwd: workerDir, stdio: "inherit" },
);
