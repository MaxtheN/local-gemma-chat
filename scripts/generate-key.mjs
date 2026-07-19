import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const keyPath = path.resolve(
  process.env.CHAT_ACCESS_KEY_FILE || path.join(rootDir, ".state", "chat.key")
);
const rotate = process.argv.includes("--rotate");
const unknownArguments = process.argv.slice(2).filter((argument) => argument !== "--rotate");

if (unknownArguments.length) {
  throw new Error(`Unknown argument: ${unknownArguments[0]}`);
}

await mkdir(path.dirname(keyPath), { recursive: true, mode: 0o700 });

let key;
try {
  key = (await readFile(keyPath, "utf8")).trim();
  if (!/^[a-f0-9]{64}$/.test(key)) {
    throw new Error(`Existing key is invalid: ${keyPath}`);
  }
  if (rotate) {
    key = randomBytes(32).toString("hex");
    await writeFile(keyPath, `${key}\n`, { mode: 0o600 });
  }
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
  key = randomBytes(32).toString("hex");
  await writeFile(keyPath, `${key}\n`, { flag: "wx", mode: 0o600 });
}

await chmod(keyPath, 0o600);

const rawPort = process.env.CHAT_PORT || "3000";
if (!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65_535) {
  throw new Error("CHAT_PORT must be between 1 and 65535");
}
const rawHost = process.env.CHAT_HOST || "127.0.0.1";
const browserHost = rawHost === "0.0.0.0" || rawHost === "::" ? "127.0.0.1" : rawHost;
const urlHost = browserHost.includes(":") ? `[${browserHost}]` : browserHost;

console.log(rotate ? `Rotated access key at ${keyPath}` : `Access key ready at ${keyPath}`);
console.log(`Protected URL: http://${urlHost}:${rawPort}/#key=${key}`);
