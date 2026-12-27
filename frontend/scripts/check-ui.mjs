import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function checkUi(ui, dist) {
  const scripts = readdirSync(join(dist ?? ui, "assets")).filter((name) =>
    name.endsWith(".js"),
  );
  if (!scripts.length) throw new Error(`No JavaScript modules in ${ui}`);
  for (const name of scripts) {
    const file = join(ui, "assets", name);
    const input = readFileSync(file);
    if (!input.length || input.includes(0)) {
      throw new Error(`Empty or corrupt JavaScript module: ${file}`);
    }
    if (dist && !input.equals(readFileSync(join(dist, "assets", name)))) {
      throw new Error(`Published module differs from build output: ${file}`);
    }
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "--check"],
      {
        input,
        windowsHide: true,
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(
        `Invalid JavaScript in ${file}: ${result.stderr.toString().slice(-600)}`,
      );
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  checkUi(fileURLToPath(new URL("../../app/ui/", import.meta.url)));
}
