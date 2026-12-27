import {
  copyFileSync,
  cpSync,
  lstatSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkUi } from "./check-ui.mjs";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const app = fileURLToPath(new URL("../../app/", import.meta.url));
const ui = join(app, "ui");
if (!statSync(join(dist, "index.html"), { throwIfNoEntry: false })?.isFile()) {
  throw new Error("frontend/dist/index.html is missing. Build the frontend before publishing.");
}

const stage = mkdtempSync(join(app, ".ui-publish-"));
const stagedUi = join(stage, "ui");
const stagedIndex = join(stage, "index.html");
const previousUi = join(stage, "previous-ui");
let backedUp = false;
let published = false;
let preserveStage = false;

try {
  cpSync(dist, stagedUi, { recursive: true });
  checkUi(stagedUi, dist);
  copyFileSync(join(stagedUi, "index.html"), stagedIndex);
  if (lstatSync(ui, { throwIfNoEntry: false })) {
    renameSync(ui, previousUi);
    backedUp = true;
  }
  renameSync(stagedUi, ui);
  published = true;
  renameSync(stagedIndex, join(app, "index.html"));
} catch (error) {
  try {
    if (published) renameSync(ui, stagedUi);
    if (backedUp) renameSync(previousUi, ui);
  } catch (rollbackError) {
    preserveStage = true;
    throw new AggregateError([error, rollbackError], `Publish rollback failed. Recovery files are in ${stage}`);
  }
  throw error;
} finally {
  if (!preserveStage) rmSync(stage, { recursive: true, force: true });
}
