import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const endpoint = process.argv[2]?.replace(/\/+$/, "");
const token = process.env.PIXORA_MIGRATION_TOKEN;
if (!endpoint || !token) {
  console.error("Usage: PIXORA_MIGRATION_TOKEN=<one-time-secret> node scripts/migrate-data.mjs https://your-service.onrender.com");
  process.exit(1);
}
const target = new URL(endpoint);
if (target.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(target.hostname)) {
  console.error("Use an HTTPS service URL to protect the migration token and account data.");
  process.exit(1);
}

const dataDir = path.resolve(process.env.PIXORA_DATA_DIR ?? "data");
const database = JSON.parse(await readFile(path.join(dataDir, "pixora.json"), "utf8"));
const files = [];
async function collect(directory) {
  for (const name of await readdir(directory)) {
    const fullPath = path.join(directory, name);
    const info = await stat(fullPath);
    if (info.isDirectory()) await collect(fullPath);
    else if (info.isFile()) {
      const relativePath = path.relative(dataDir, fullPath).split(path.sep).join("/");
      files.push({ path: relativePath, contentBase64: (await readFile(fullPath)).toString("base64") });
    }
  }
}

await collect(path.join(dataDir, "uploads"));
const form = new FormData();
form.append("bundle", new Blob([JSON.stringify({ database, files })], { type: "application/json" }), "pixora-migration.json");
const response = await fetch(`${target.origin}/api/admin/import`, {
  method: "POST",
  headers: { Authorization: `Bearer ${token}` },
  body: form,
});
const result = await response.json().catch(() => ({}));
if (!response.ok) {
  console.error(result.error ?? `Migration failed with HTTP ${response.status}.`);
  process.exit(1);
}
console.log(`Imported ${result.importedUsers} account(s), ${result.importedPhotos} photo(s), and ${result.importedFiles} file(s).`);
