/**
 * Actor Runtime — loads and manages Actor Wasm instances.
 * Handles the init/update/render lifecycle and state management.
 *
 * Usage:
 *   const actor = await createActor(wasmBytes, configJson);
 *   const { html, commands } = actor.render();
 *   const { html, commands } = actor.update(eventJson);
 *   actor.destroy();
 */

/**
 * Create an Actor instance from Wasm bytes and config JSON.
 * @param {BufferSource} wasmBytes
 * @param {string} configJson
 * @returns {Promise<ActorInstance>}
 */
export async function createActor(wasmBytes, configJson) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const { alloc, dealloc, init, update, render, memory } = instance.exports;

  // Encode config and call init
  const encoder = new TextEncoder();
  const configBytes = encoder.encode(configJson);
  const configPtr = alloc(configBytes.length);
  new Uint8Array(memory.buffer, configPtr, configBytes.length).set(configBytes);

  const stateHandle = init(configPtr, configBytes.length);
  dealloc(configPtr, configBytes.length);

  if (stateHandle === 0) {
    throw new Error("Actor init failed");
  }

  return new ActorInstance(instance, stateHandle);
}

class ActorInstance {
  constructor(instance, stateHandle) {
    this._instance = instance;
    this._stateHandle = stateHandle;
    this._exports = instance.exports;
  }

  /**
   * Send an event to the Actor. Returns the new render output.
   * @param {string} eventJson
   * @returns {{ html: string, commands: Array }}
   */
  update(eventJson) {
    const { alloc, dealloc, update, memory } = this._exports;
    const encoder = new TextEncoder();
    const eventBytes = encoder.encode(eventJson);
    const eventPtr = alloc(eventBytes.length);
    new Uint8Array(memory.buffer, eventPtr, eventBytes.length).set(eventBytes);

    this._stateHandle = update(this._stateHandle, eventPtr, eventBytes.length);
    dealloc(eventPtr, eventBytes.length);

    return this.render();
  }

  /**
   * Render the current state.
   * @returns {{ html: string, commands: Array }}
   */
  render() {
    const { render, dealloc, memory } = this._exports;
    const result = render(this._stateHandle);

    const resultBig = BigInt(result);
    const outPtr = Number(resultBig >> 32n);
    const outLen = Number(resultBig & 0xFFFFFFFFn);

    const outBytes = new Uint8Array(memory.buffer, outPtr, outLen);
    const output = new TextDecoder().decode(outBytes.slice());
    dealloc(outPtr, outLen);

    const parsed = JSON.parse(output);
    return {
      html: parsed.html || "",
      commands: parsed.commands || [],
    };
  }

  /**
   * Destroy the Actor, freeing its state.
   */
  destroy() {
    // State is freed by the Wasm GC when the instance is dropped
    this._instance = null;
    this._stateHandle = 0;
  }
}
