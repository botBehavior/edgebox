import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runBox } from "./box_runtime.js";

const args = process.argv.slice(2);
if (args.length < 2) {
  console.error("Usage: node runner/run_box.js <wasm_path> <input_json_path> [layout_json_path]");
  console.error("  layout_json_path: a stored layout (layout.json) to pass as input.layout,");
  console.error("  as the server does for the layout interpreter Box (data/boxes/layout.wasm).");
  process.exit(1);
}

const [wasmPath, inputPath, layoutPath] = args;

// Resolve output dir relative to project root
const __dirname = dirname(fileURLToPath(import.meta.url));
const outputDir = `${dirname(__dirname)}/outputs`;
const outputPath = `${outputDir}/result.json`;

try {
  // Read files
  const wasmBytes = await readFile(wasmPath);
  let inputJson = await readFile(inputPath, "utf-8");

  // Validate input is parseable JSON
  let input;
  try {
    input = JSON.parse(inputJson);
  } catch {
    console.error("Invalid JSON input");
    process.exit(1);
  }

  if (layoutPath) {
    try {
      input.layout = JSON.parse(await readFile(layoutPath, "utf-8"));
    } catch {
      console.error("Invalid layout JSON");
      process.exit(1);
    }
    inputJson = JSON.stringify(input);
  }

  // Execute the Box
  let outputStr;
  try {
    outputStr = await runBox(wasmBytes, inputJson);
  } catch (e) {
    console.error(`Box execution failed: ${e.message}`);
    process.exit(1);
  }

  // Parse and validate output
  let output;
  try {
    output = JSON.parse(outputStr);
  } catch {
    console.error("Box returned invalid JSON output");
    process.exit(1);
  }

  // Check for error response
  if (output.error) {
    console.error(`Box error: ${output.error}`);
    process.exit(1);
  }

  // Validate html field
  if (typeof output.html !== "string" || output.html.length === 0) {
    console.error("Box returned invalid output schema (missing or empty html)");
    process.exit(1);
  }

  // Write result and print HTML
  await mkdir(outputDir, { recursive: true });
  await writeFile(outputPath, outputStr, "utf-8");
  process.stdout.write(output.html);
} catch (e) {
  console.error(`Runner error: ${e.message}`);
  process.exit(1);
}
