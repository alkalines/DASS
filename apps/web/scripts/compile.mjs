// Build the single-file dass-web artifact:
//   bun scripts/compile.mjs [--skip-vite-build] [--target=bun-linux-x64] [--outfile=dist/dass-web]
// Runs the Vite/Nitro production build (unless skipped), then compiles
// the Nitro server entry with Bun, embedding .output/public assets.
// See docs/web-interface-spike.md for the spike outcome behind this shape.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const found = args.find((arg) => arg.startsWith(`${name}=`));
  return found ? found.slice(name.length + 1) : fallback;
};
const target = option("--target", process.env.DASS_WEB_TARGET ?? "bun-linux-x64");
const outfile = resolve(appDir, option("--outfile", "dist/dass-web"));

function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, { cwd: appDir, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${command} ${commandArgs.join(" ")}`);
  }
}

if (!args.includes("--skip-vite-build")) {
  run("bun", ["x", "vite", "build"]);
}
run("bun", [
  "build",
  "--compile",
  "--no-compile-autoload-dotenv",
  "--no-compile-autoload-bunfig",
  `--target=${target}`,
  `--outfile=${outfile}`,
  resolve(appDir, ".output/server/index.mjs"),
  `--asset=${resolve(appDir, ".output/public")}`,
]);
console.log(`dass-web compiled: ${outfile}`);
