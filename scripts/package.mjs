import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { archiveParts } from "../extension/lib/zip-file.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const extension = join(root, "extension");

async function collect(folder = "") {
  const entries = await readdir(join(extension, folder), { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((first, second) => first.name.localeCompare(second.name, "en"))) {
    const name = folder ? folder + "/" + entry.name : entry.name;
    if (entry.isDirectory()) files.push(...await collect(name));
    else if (entry.isFile() && /\.(?:js|css|html|png|webp|json)$/u.test(entry.name)) {
      files.push([name, await readFile(join(extension, name))]);
    }
  }
  return files;
}

const files = await collect();
files.push(["README.md", await readFile(join(root, "README.md"))]);
const manifest = JSON.parse(files.find(([name]) => name === "manifest.json")[1].toString());
const output = "cuemargin-" + manifest.version + ".zip";
const bytes = Buffer.concat(archiveParts(files));
await mkdir(join(root, "dist"), { recursive: true });
await writeFile(join(root, "dist", output), bytes);
console.log(output + "  " + createHash("sha256").update(bytes).digest("hex"));
