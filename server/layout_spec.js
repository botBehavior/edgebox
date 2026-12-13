// Layout specs: validation and sanitizing.
//
// A layout spec says which blocks a user's page has and where they sit on the
// grid. Specs arrive from atproto records (anyone on the network can publish
// one) and from the editor. The server validates a spec, sanitizes it with
// sanitizeSpec, stores the result and hands it to the prebuilt layout
// interpreter Box (boxes/layoutbox, data/boxes/layout.wasm) as input.layout.
// The interpreter re-checks every value with the same allowlists, so a spec
// that skips this module still cannot inject markup or CSS.

const VALID_TYPES = new Set(["text", "image", "posts", "link", "music", "actor", "banner", "identity", "feed"]);

// --- Input hardening --------------------------------------------------------
//
// Layout specs arrive from atproto records (anyone on the network can publish
// one) and from the editor. Every value that reaches generated Rust source or
// HTML attributes/CSS is checked here: integers must be integers, CSS values
// and URLs must match conservative allowlists. Unsafe optional values are
// dropped rather than rejected, so an old layout still compiles.

const MAX_GRID_UNITS = 1000;
const MAX_POSTS_LIMIT = 1000;
const MAX_COLUMNS = 48;

// Plain CSS values: colors, lengths, keywords, rgb()/calc()/var(), font lists.
// No quotes other than ', no ; { } < > \ and no url()/expression()/@import.
const CSS_VALUE_RE = /^[A-Za-z0-9#.,%()\s+\-\/'!]{1,200}$/;
const CSS_FORBIDDEN_RE = /url\s*\(|expression|@import|javascript:/i;
const CSS_LENGTH_RE = /^\d{1,5}(\.\d{1,4})?(px|rem|em|%|vh|vw|ch)?$/;
// Absolute http(s) URL without quotes, whitespace, parens, angle brackets or backslashes.
const EXTERNAL_URL_RE = /^https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&*+,;=%]{1,2000}$/;
// Relative asset path inside the user's /box-assets/<user>/ bundle.
const ASSET_PATH_RE = /^[A-Za-z0-9_\-][A-Za-z0-9._\-\/]{0,199}$/;
const ACTOR_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_\-.]{0,63}$/;

function isSafeCss(v) {
  return typeof v === "string" && CSS_VALUE_RE.test(v) && !CSS_FORBIDDEN_RE.test(v);
}

function safeCss(v) {
  return isSafeCss(v) ? v : undefined;
}

function safeCssLength(v) {
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return `${v}px`;
  return typeof v === "string" && (CSS_LENGTH_RE.test(v) || v === "auto") ? v : undefined;
}

function isExternalUrl(v) {
  return typeof v === "string" && EXTERNAL_URL_RE.test(v);
}

// External http(s) URL or a bundled asset path. Anything else is dropped.
function safeMediaRef(v) {
  if (typeof v !== "string" || v === "") return undefined;
  if (isExternalUrl(v)) return v;
  if (ASSET_PATH_RE.test(v) && !v.split("/").includes("..")) return v;
  return undefined;
}

function isGridInt(v, max = MAX_GRID_UNITS) {
  return Number.isInteger(v) && v >= 1 && v <= max;
}

function optString(v) {
  if (v == null) return undefined;
  return typeof v === "string" ? v : String(v);
}

function sanitizeStyle(style) {
  if (!style || typeof style !== "object") return undefined;
  const out = {};
  for (const k of ["background", "color", "padding", "borderRadius", "border"]) {
    const v = safeCss(style[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/**
 * Returns a copy of a (validated) spec in which every value that is
 * interpolated into generated source has a safe type and shape.
 */
export function sanitizeSpec(spec) {
  const layout = spec.layout.map((node) => {
    const n = {
      type: node.type,
      class: node.class || "view",
      visible: node.visible,
      col: node.col, row: node.row, colSpan: node.colSpan, rowSpan: node.rowSpan,
      limit: node.limit,
      content: optString(node.content),
      label: optString(node.label),
      title: optString(node.title),
      artist: optString(node.artist),
      url: optString(node.url),
      src: node.type === "image" || node.type === "music" ? safeMediaRef(node.src) : undefined,
      imageUrl: safeMediaRef(node.imageUrl),
      artUrl: safeMediaRef(node.artUrl),
      fontSize: safeCss(node.fontSize),
      color: safeCss(node.color),
      textAlign: safeCss(node.textAlign),
      fontWeight: safeCss(node.fontWeight),
      fontStyle: safeCss(node.fontStyle),
      maxHeight: safeCssLength(node.maxHeight),
      defaultTab: node.defaultTab,
      actorId: node.actorId,
      actorConfig: node.actorConfig,
      // Serialized here so the layout Box reproduces JavaScript's key order.
      actorConfigJson: node.type === "actor" ? JSON.stringify(node.actorConfig || {}) : undefined,
      style: sanitizeStyle(node.style),
    };
    return n;
  });

  const out = { boxType: spec.boxType, layout };
  if (spec.grid) {
    out.grid = {
      columns: spec.grid.columns,
      gap: safeCssLength(spec.grid.gap) || "1rem",
      rowHeight: safeCssLength(spec.grid.rowHeight),
    };
  }
  if (spec.theme && typeof spec.theme === "object") {
    const t = spec.theme;
    out.theme = {
      preset: Object.prototype.hasOwnProperty.call(THEME_PRESETS, t.preset) ? t.preset : undefined,
      background: safeCss(t.background),
      textColor: safeCss(t.textColor),
      accentColor: safeCss(t.accentColor),
      fontFamily: safeCss(t.fontFamily),
      borderRadius: safeCss(t.borderRadius),
      padding: safeCss(t.padding),
      backgroundImage: safeMediaRef(t.backgroundImage),
    };
  }
  return out;
}


/**
 * Validate a layout spec. Returns { valid: true } or { valid: false, error: string }.
 */
export function validateLayout(spec) {
  if (!spec || typeof spec !== "object") {
    return { valid: false, error: "Layout spec must be an object" };
  }
  if (spec.boxType !== "personal") {
    return { valid: false, error: `Unsupported boxType: "${spec.boxType}". Only "personal" is supported.` };
  }
  if (!Array.isArray(spec.layout) || spec.layout.length === 0) {
    return { valid: false, error: "Layout must be a non-empty array" };
  }

  if (spec.grid != null && (typeof spec.grid !== "object" || Array.isArray(spec.grid))) {
    return { valid: false, error: "grid must be an object" };
  }
  if (spec.grid?.columns != null && !isGridInt(spec.grid.columns, MAX_COLUMNS)) {
    return { valid: false, error: `grid.columns must be an integer between 1 and ${MAX_COLUMNS}` };
  }
  if (spec.layout.length > 200) {
    return { valid: false, error: "Layout has too many nodes (max 200)" };
  }
  const columns = spec.grid?.columns || 12;

  for (const node of spec.layout) {
    if (!node || typeof node !== "object") {
      return { valid: false, error: "Layout nodes must be objects" };
    }
    if (!node.type || !VALID_TYPES.has(node.type)) {
      return { valid: false, error: `Unknown layout type: "${node.type}". Valid types: ${[...VALID_TYPES].join(", ")}` };
    }
    const cls = node.class || "view";
    if (cls === "actor" && node.type !== "actor") {
      return { valid: false, error: `class "actor" is only allowed on actor type nodes` };
    }
    if (cls === "micro-actor" && node.type !== "music") {
      return { valid: false, error: `class "micro-actor" is only allowed on music type` };
    }
    if (cls !== "view" && cls !== "micro-actor" && cls !== "actor") {
      return { valid: false, error: `Unknown class: "${cls}". Supported: "view", "micro-actor", "actor".` };
    }
    if (node.type === "actor" && !node.actorId) {
      return { valid: false, error: `Actor node requires an "actorId" field` };
    }

    // Type-specific validation (allow empty strings — sanitize_url/escape_html handle them)
    if (node.type === "image" && node.src != null && typeof node.src !== "string") {
      return { valid: false, error: `Image node "src" must be a string` };
    }
    if (node.type === "text" && node.content != null && typeof node.content !== "string") {
      return { valid: false, error: `Text node "content" must be a string` };
    }

    // Numeric fields are interpolated into generated source: integers only.
    for (const k of ["col", "row", "colSpan", "rowSpan"]) {
      if (node[k] != null && !isGridInt(node[k])) {
        return { valid: false, error: `Node ${k} must be an integer between 1 and ${MAX_GRID_UNITS}` };
      }
    }
    if (node.limit != null && !isGridInt(node.limit, MAX_POSTS_LIMIT)) {
      return { valid: false, error: `Posts limit must be an integer between 1 and ${MAX_POSTS_LIMIT}` };
    }
    if (node.type === "actor" && !ACTOR_ID_RE.test(String(node.actorId))) {
      return { valid: false, error: `Invalid actorId` };
    }
    if (node.actorConfig != null && (typeof node.actorConfig !== "object" || Array.isArray(node.actorConfig))) {
      return { valid: false, error: `actorConfig must be an object` };
    }

    // Grid bounds validation (only if grid fields present)
    if (node.col != null) {
      if (node.col < 1) {
        return { valid: false, error: `Node col must be >= 1 (got ${node.col})` };
      }
      const span = node.colSpan || 1;
      if (node.col + span - 1 > columns) {
        return { valid: false, error: `Node at col ${node.col} with colSpan ${span} exceeds ${columns} columns` };
      }
    }
  }

  // Collision detection (only for grid layouts with positioned nodes)
  if (spec.grid && spec.layout.some(n => n.col != null)) {
    const maxRow = Math.max(...spec.layout.filter(n => n.visible !== false).map(n => (n.row || 1) + (n.rowSpan || 1) - 1));
    const grid = Array.from({ length: maxRow + 1 }, () => new Array(columns + 1).fill(false));

    for (let i = 0; i < spec.layout.length; i++) {
      const n = spec.layout[i];
      if (n.visible === false || n.col == null) continue;
      const col = n.col;
      const row = n.row || 1;
      const cs = n.colSpan || 1;
      const rs = n.rowSpan || 1;

      for (let r = row; r < row + rs; r++) {
        for (let c = col; c < col + cs; c++) {
          if (r >= grid.length || c >= grid[0].length) continue;
          if (grid[r][c]) {
            return { valid: false, error: `Overlapping cells at row ${r}, col ${c}` };
          }
          grid[r][c] = true;
        }
      }
    }
  }

  return { valid: true };
}

/**
 * Generate Rust source code from a layout spec.
 * @param {Object} spec - The layout specification
 * @returns {string} Complete lib.rs source code
 */
// --- Theme presets ---
const THEME_PRESETS = {
  light:   { background: "#ffffff", textColor: "#1a1a1a", accentColor: "#2563eb", fontFamily: "system-ui, sans-serif", borderRadius: "8px" },
  dark:    { background: "#1a1a2e", textColor: "#e0e0e0", accentColor: "#e94560", fontFamily: "system-ui, sans-serif", borderRadius: "8px" },
  warm:    { background: "#faf5f0", textColor: "#3d2c1e", accentColor: "#c75c2e", fontFamily: "Georgia, serif", borderRadius: "6px" },
  neon:    { background: "#0a0a0a", textColor: "#00ff88", accentColor: "#ff00ff", fontFamily: "monospace", borderRadius: "4px" },
  minimal: { background: "#f8f8f8", textColor: "#333333", accentColor: "#333333", fontFamily: "system-ui, sans-serif", borderRadius: "0px" },
};

export { THEME_PRESETS };

/**
 * Default layout matching box_v1 behavior.
 */
export const DEFAULT_LAYOUT = {
  boxType: "personal",
  grid: { columns: 12, gap: "1rem" },
  layout: [
    { type: "text", class: "view", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "Welcome", fontSize: "2rem", fontWeight: "bold", textAlign: "center" },
    { type: "posts", class: "view", col: 1, colSpan: 12, row: 2, rowSpan: 1 },
  ],
};
