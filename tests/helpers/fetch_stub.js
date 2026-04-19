// Stubs globalThis.fetch so tests can drive network-facing code paths.
//
//   import { withFetchStub } from '../helpers/fetch_stub.js';
//   await withFetchStub(
//     { 'https://example/foo': { status: 200, body: { ok: true } } },
//     async () => { ... }
//   );
//
// Routes are matched by exact URL, URL prefix, or matcher function.
// Bodies can be JSON objects (auto-stringified) or strings.

export function withFetchStub(routes, fn) {
  const prev = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    // input can be a string, URL, or Request. Normalize to a URL string.
    const url = typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input?.url || String(input);
    calls.push({ url, init });
    for (const [key, resp] of Object.entries(routes)) {
      if (url === key || url.startsWith(key)) {
        return makeResponse(resp);
      }
    }
    for (const [key, resp] of Object.entries(routes)) {
      if (typeof resp === "function" && typeof key === "string" && key.startsWith("fn:")) {
        const match = resp(url, init);
        if (match) return makeResponse(match);
      }
    }
    // Default: 404
    return makeResponse({ status: 404, body: "not found" });
  };
  return Promise.resolve(fn(calls)).finally(() => {
    globalThis.fetch = prev;
  });
}

function makeResponse({ status = 200, body = "", headers = {} }) {
  const isJson = body && typeof body === "object";
  const text = isJson ? JSON.stringify(body) : String(body);
  const h = new Headers(
    isJson ? { "content-type": "application/json", ...headers } : headers,
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : `HTTP ${status}`,
    headers: h,
    url: "",
    redirected: false,
    type: "basic",
    async text() { return text; },
    async json() { return isJson ? body : JSON.parse(text); },
    async arrayBuffer() { return new TextEncoder().encode(text).buffer; },
    clone() { return makeResponse({ status, body, headers }); },
  };
}
