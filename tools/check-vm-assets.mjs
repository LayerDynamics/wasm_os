// Check actual checkout bytes before browser tests try to boot the VM. The Git
// blobs supply the declared LFS sizes/hashes; a cached local binary is not proof
// that a clean runner's checkout materialized those same assets.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assets = [
  "third_party/tinyemu/riscvemu64-wasm.wasm",
  "assets/linux/bbl64.bin",
  "assets/linux/kernel-riscv64.bin",
  "assets/linux/root-riscv64.bin",
  "assets/linux/riscv64-rootfs/blk000000000.bin",
];
for (const path of assets) {
  const declared = execFileSync("git", ["show", `HEAD:${path}`], { cwd: root });
  const actual = readFileSync(resolve(root, path));
  if (actual.subarray(0, 70).toString().startsWith("version https://git-lfs.github.com/spec/v1")) {
    throw new Error(`${path} is still a Git LFS pointer. Check .gitattributes and enable LFS checkout.`);
  }
  const pointer = declared.toString().match(/^version https:\/\/git-lfs.github.com\/spec\/v1\noid sha256:([a-f0-9]{64})\nsize (\d+)\n?$/);
  const expectedHash = pointer?.[1] ?? createHash("sha256").update(declared).digest("hex");
  const expectedSize = pointer ? Number(pointer[2]) : declared.length;
  const actualHash = createHash("sha256").update(actual).digest("hex");
  if (actual.length !== expectedSize || actualHash !== expectedHash) {
    throw new Error(`${path} does not match its committed VM image: expected ${expectedSize} bytes / ${expectedHash}, got ${actual.length} bytes / ${actualHash}`);
  }
  console.log(`${path}: ${actual.length} bytes, SHA256 ${actualHash}`);
}
