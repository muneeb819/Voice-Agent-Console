/* Copy the ONNX Runtime WebAssembly files into public/ort/ so in-browser models (the barge-in VAD)
 * load from this server, never from a CDN. Runs before every build (npm "prebuild"). */
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const src = join(process.cwd(), "node_modules", "onnxruntime-web", "dist");
const dst = join(process.cwd(), "public", "ort");
if (!existsSync(src)) {
  console.warn("vendor-ml: onnxruntime-web not installed; the neural VAD will fall back to energy detection");
  process.exit(0);
}
mkdirSync(dst, { recursive: true });
let n = 0;
for (const f of readdirSync(src)) {
  if (/^ort-wasm-simd-threaded(\.jsep)?\.(wasm|mjs)$/.test(f)) {
    copyFileSync(join(src, f), join(dst, f));
    n++;
  }
}
console.log(`vendor-ml: ${n} ONNX Runtime files -> public/ort/`);
