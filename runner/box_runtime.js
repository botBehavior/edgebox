/**
 * Core WebAssembly Box execution runtime.
 * ~40 lines. Zero dependencies. Works in Node.js, Deno, and browsers.
 *
 * @param {BufferSource} wasmBytes - The compiled .wasm binary
 * @param {string} inputJson - JSON string matching the Host API contract
 * @returns {Promise<string>} - Raw JSON output string from the Box
 */
export async function runBox(wasmBytes, inputJson) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const { alloc, render, dealloc, memory } = instance.exports;

  // Encode input JSON to bytes
  const encoder = new TextEncoder();
  const inputBytes = encoder.encode(inputJson);

  // Allocate input buffer in Wasm memory and write input
  const inputPtr = alloc(inputBytes.length);
  new Uint8Array(memory.buffer, inputPtr, inputBytes.length).set(inputBytes);

  // Call render — returns packed (out_ptr << 32 | out_len) as i64/BigInt
  const result = render(inputPtr, inputBytes.length);

  // Free the input buffer
  dealloc(inputPtr, inputBytes.length);

  // Unpack the result
  const resultBig = BigInt(result);
  const outPtr = Number(resultBig >> 32n);
  const outLen = Number(resultBig & 0xFFFFFFFFn);

  // Read output from Wasm linear memory
  const outBytes = new Uint8Array(memory.buffer, outPtr, outLen);
  const output = new TextDecoder().decode(outBytes.slice());

  // Free the output buffer
  dealloc(outPtr, outLen);

  return output;
}
