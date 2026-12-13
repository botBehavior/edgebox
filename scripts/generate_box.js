/**
 * edgeBox Code Generator
 * Transforms a layout JSON spec into Rust source code for a Box.
 *
 * Usage as module: import { generateBoxSource, validateLayout } from './generate_box.js'
 * Usage as CLI:    node scripts/generate_box.js <username>
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");

const VALID_TYPES = new Set(["text", "image", "posts", "link", "music", "actor", "banner", "identity", "feed"]);

/**
 * Escape a value for embedding inside a Rust string literal.
 * Non-strings are stringified. Backslash and double quote are escaped, and
 * every control character becomes a \u{..} escape, so no input can end the
 * literal or inject Rust tokens.
 */
function escapeRustString(s) {
  if (s == null) return "";
  return String(s).replace(/[\\"\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) => {
    if (c === "\\") return "\\\\";
    if (c === '"') return '\\"';
    return `\\u{${c.codePointAt(0).toString(16)}}`;
  });
}

/**
 * HTML-escape for an attribute value (used for data-actor-config, which is
 * single-quoted in the output).
 */
function escapeHtmlAttr(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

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

// --- View fragment templates ---

const FRAGMENTS = {
  text: (node) => {
    const content = escapeRustString(node.content || "");
    const styles = [];
    if (node.fontSize) styles.push(`font-size:${escapeRustString(node.fontSize)}`);
    if (node.color) styles.push(`color:${escapeRustString(node.color)}`);
    if (node.textAlign) styles.push(`text-align:${escapeRustString(node.textAlign)}`);
    if (node.fontWeight) styles.push(`font-weight:${escapeRustString(node.fontWeight)}`);
    if (node.fontStyle) styles.push(`font-style:${escapeRustString(node.fontStyle)}`);
    const styleAttr = styles.length > 0 ? ` style=\\"${styles.join(";")}\\"` : "";
    return `
    // Text
    html.push_str("<div${styleAttr}>");
    html.push_str(&escape_html("${content}"));
    html.push_str("</div>");`;
  },

  image: (node) => {
    const src = escapeRustString(node.src || "");
    const isExternal = (node.src || "").startsWith("http://") || (node.src || "").startsWith("https://");
    // Fit-to-cell: image fills its allocation via object-fit:cover. When the
    // cell is bigger than the image's natural ratio the image crops rather
    // than leaves empty space; users resize the cell for the crop they want.
    const imgStyle = "width:100%;height:100%;object-fit:cover;display:block";
    if (isExternal) {
      return `
    // Image (external)
    html.push_str(&format!("<img src=\\"{}\\" style=\\"${imgStyle}\\">", sanitize_url("${src}")));`;
    }
    // For bundled paths, sanitize_url will pass through relative paths like "assets/x.jpg"
    // but block "javascript:" etc. The /box-assets/ prefix makes it a safe absolute path.
    return `
    // Image (bundled)
    {
        let img_src = sanitize_url("${src}");
        if img_src != "#" {
            html.push_str("<img src=\\"/box-assets/");
            html.push_str(&escape_html(&input.profile.username));
            html.push_str("/");
            html.push_str(&img_src);
            html.push_str("\\" style=\\"${imgStyle}\\">");
        }
    }`;
  },

  banner: (node) => {
    // Atproto profile banner — hero image from app.bsky.actor.profile.
    // Fills the cell the user sized for it; rowSpan + grid.rowHeight control
    // the visible height. Fit-to-cell contract: no per-node height knob.
    return `
    // Banner
    if let Some(ref banner) = input.profile.banner_url {
        if !banner.is_empty() {
            html.push_str(&format!(
                "<div class=\\"lb-banner\\" style=\\"width:100%;height:100%\\"><img src=\\"{}\\" alt=\\"\\" loading=\\"lazy\\" style=\\"width:100%;height:100%;object-fit:cover;display:block;border-radius:var(--lb-radius,8px)\\"></div>",
                sanitize_url(banner),
            ));
        }
    }`;
  },

  posts: (node) => {
    const iter = Number.isInteger(node.limit)
      ? `input.posts.iter().take(${node.limit}usize)`
      : "&input.posts";
    // Rich rendering: author chip, content with facet spans (links/mentions/tags),
    // embeds (images/external cards/quotes). Plain-text fallback when no facets.
    //
    // The cell wrapper (absolute-positioned, overflow:auto) handles scroll
    // for us — posts naturally flow inside the cell and scroll when they
    // exceed its height. Authors can still pass an explicit maxHeight for
    // a tighter INTERNAL limit than the cell itself provides.
    const explicitMax = typeof node.maxHeight === "string" ? node.maxHeight : null;
    const useScroll = explicitMax && explicitMax !== "auto" && explicitMax !== "" && explicitMax !== "0";
    const sectionOpen = useScroll
      ? `<section class=\\"lb-posts lb-posts-scroll\\" style=\\"--lb-posts-max:${escapeRustString(explicitMax)}\\">`
      : `<section class=\\"lb-posts\\">`;
    return `
    // Posts
    if !input.posts.is_empty() {
        html.push_str("${sectionOpen}");
        for post in ${iter} {
            html.push_str(&render_post_article(post));
        }
        html.push_str("</section>");
    }`;
  },

  feed: (node, index) => {
    // Composite tabbed view: Posts / Replies / Media / Likes.
    // Pure-CSS tabs via hidden radio inputs + :checked ~ selectors.
    // Each feed instance gets a unique idx-suffixed radio group so multiple
    // feed views in the same layout keep independent tab state.
    const idx = index != null ? index : 0;
    const allowed = ["posts", "replies", "media", "likes"];
    const defaultTab = allowed.includes(node.defaultTab) ? node.defaultTab : "posts";
    const cb = (name) => (name === defaultTab ? " checked" : "");
    const n = (name) => `lb-feed-${idx}-${name}`;
    const instanceStyle = [
      `#${n("posts")}:checked ~ .lb-feed-panels .lb-feed-panel-posts`,
      `#${n("replies")}:checked ~ .lb-feed-panels .lb-feed-panel-replies`,
      `#${n("media")}:checked ~ .lb-feed-panels .lb-feed-panel-media`,
      `#${n("likes")}:checked ~ .lb-feed-panels .lb-feed-panel-likes`,
    ].join(",") + `{display:flex}` +
      [
        `#${n("posts")}:checked ~ .lb-feed-tabs label[for=${n("posts")}]`,
        `#${n("replies")}:checked ~ .lb-feed-tabs label[for=${n("replies")}]`,
        `#${n("media")}:checked ~ .lb-feed-tabs label[for=${n("media")}]`,
        `#${n("likes")}:checked ~ .lb-feed-tabs label[for=${n("likes")}]`,
      ].join(",") + `{color:var(--lb-text,#1f2937);border-bottom-color:var(--lb-accent,var(--lb-primary,#3b82f6))}`;

    return `
    // Feed — tabbed posts/replies/media/likes
    html.push_str("<section class=\\"lb-feed\\" data-feed=\\"${idx}\\">");
    html.push_str("<input type=\\"radio\\" name=\\"lb-feed-${idx}\\" id=\\"${n("posts")}\\"${cb("posts")}>");
    html.push_str("<input type=\\"radio\\" name=\\"lb-feed-${idx}\\" id=\\"${n("replies")}\\"${cb("replies")}>");
    html.push_str("<input type=\\"radio\\" name=\\"lb-feed-${idx}\\" id=\\"${n("media")}\\"${cb("media")}>");
    html.push_str("<input type=\\"radio\\" name=\\"lb-feed-${idx}\\" id=\\"${n("likes")}\\"${cb("likes")}>");
    html.push_str("<nav class=\\"lb-feed-tabs\\">");
    html.push_str("<label for=\\"${n("posts")}\\">Posts</label>");
    html.push_str("<label for=\\"${n("replies")}\\">Replies</label>");
    html.push_str("<label for=\\"${n("media")}\\">Media</label>");
    html.push_str("<label for=\\"${n("likes")}\\">Likes</label>");
    html.push_str("</nav>");
    html.push_str("<style>${instanceStyle}</style>");
    html.push_str("<div class=\\"lb-feed-panels\\">");

    // Posts
    html.push_str("<section class=\\"lb-feed-panel lb-feed-panel-posts\\">");
    for post in &input.posts {
        html.push_str(&render_post_article(post));
    }
    html.push_str("</section>");

    // Replies
    html.push_str("<section class=\\"lb-feed-panel lb-feed-panel-replies\\">");
    for post in &input.replies {
        html.push_str(&render_post_article(post));
    }
    html.push_str("</section>");

    // Media (union of posts + replies, filter to those with image embeds)
    html.push_str("<section class=\\"lb-feed-panel lb-feed-panel-media\\">");
    for post in input.posts.iter().chain(input.replies.iter()).filter(|p| post_has_image_embed(p)) {
        html.push_str(&render_post_article(post));
    }
    html.push_str("</section>");

    // Likes
    html.push_str("<section class=\\"lb-feed-panel lb-feed-panel-likes\\">");
    for post in &input.likes {
        html.push_str(&render_post_article(post));
    }
    html.push_str("</section>");

    html.push_str("</div></section>");`;
  },

  identity: (_node) => {
    // Composite profile block: banner + avatar + displayName + handle +
    // bio + follower/following/posts counts + join date + pinned post.
    // All data sourced from input.profile — no per-node knobs.
    // Every sub-section collapses gracefully when its field is absent.
    return `
    // Identity
    html.push_str("<section class=\\"lb-identity\\">");

    // Banner (optional). Gradient fallback lives on .lb-identity-banner CSS.
    html.push_str("<div class=\\"lb-identity-banner\\">");
    if let Some(ref banner) = input.profile.banner_url {
        if !banner.is_empty() {
            html.push_str(&format!("<img src=\\"{}\\" alt=\\"\\" loading=\\"lazy\\">", sanitize_url(banner)));
        }
    }
    html.push_str("</div>");

    // Avatar (optional) — sibling of body so its negative top margin isn't
    // clipped by the body's scroll container.
    if let Some(ref avatar) = input.profile.avatar_url {
        if !avatar.is_empty() {
            html.push_str(&format!("<img class=\\"lb-identity-avatar\\" src=\\"{}\\" alt=\\"\\">", sanitize_url(avatar)));
        }
    }

    html.push_str("<div class=\\"lb-identity-body\\">");

    // Display name
    if !input.profile.display_name.is_empty() {
        html.push_str(&format!("<h1 class=\\"lb-identity-name\\">{}</h1>", escape_html(&input.profile.display_name)));
    }

    // Handle (atproto handle == username in this build)
    if !input.profile.username.is_empty() {
        html.push_str(&format!("<span class=\\"lb-identity-handle\\">@{}</span>", escape_html(&input.profile.username)));
    }

    // Bio
    if !input.profile.bio.is_empty() {
        html.push_str(&format!("<p class=\\"lb-identity-bio\\">{}</p>", escape_html(&input.profile.bio)));
    }

    // Stats row
    html.push_str("<div class=\\"lb-identity-stats\\">");
    html.push_str(&format!("<span><strong>{}</strong> followers</span>", format_count(input.profile.followers_count)));
    html.push_str(&format!("<span><strong>{}</strong> following</span>", format_count(input.profile.follows_count)));
    html.push_str(&format!("<span><strong>{}</strong> posts</span>", format_count(input.profile.posts_count)));
    if let Some(ref joined) = input.profile.joined_at {
        if let (Some(year), Some(month_num)) = (joined.get(0..4), joined.get(5..7)) {
            let month_name = match month_num {
                "01" => "Jan", "02" => "Feb", "03" => "Mar", "04" => "Apr",
                "05" => "May", "06" => "Jun", "07" => "Jul", "08" => "Aug",
                "09" => "Sep", "10" => "Oct", "11" => "Nov", "12" => "Dec",
                _ => ""
            };
            if !month_name.is_empty() {
                html.push_str(&format!("<time class=\\"lb-identity-joined\\">Joined {} {}</time>", month_name, year));
            }
        }
    }
    html.push_str("</div>");

    // Pinned post (optional) — wrap the shared article renderer so the
    // pinned post gets its own accent top-border via .lb-identity-pinned.
    if let Some(ref pinned) = input.profile.pinned_post {
        html.push_str("<div class=\\"lb-identity-pinned\\">");
        html.push_str(&render_post_article(pinned));
        html.push_str("</div>");
    }

    html.push_str("</div></section>");`;
  },

  link: (node) => {
    const url = escapeRustString(node.url || "");
    const label = escapeRustString(node.label || "");
    const imageUrl = node.imageUrl ? escapeRustString(node.imageUrl) : null;
    const imgIsExternal = (node.imageUrl || "").startsWith("http://") || (node.imageUrl || "").startsWith("https://");
    let imgTag = "";
    if (imageUrl) {
      if (imgIsExternal) {
        imgTag = `\n    html.push_str(&format!("<img src=\\"{}\\" style=\\"max-width:100%;height:auto;display:block;margin-bottom:0.5rem\\">", sanitize_url("${imageUrl}")));`;
      } else {
        imgTag = `\n    html.push_str("<img src=\\"/box-assets/");\n    html.push_str(&escape_html(&input.profile.username));\n    html.push_str("/${imageUrl}\\" style=\\"max-width:100%;height:auto;display:block;margin-bottom:0.5rem\\">");`;
      }
    }
    return `
    // Link${imgTag}
    html.push_str("<a href=\\"");
    html.push_str(&sanitize_url("${url}"));
    html.push_str("\\" style=\\"display:block;text-decoration:none;color:inherit\\">");
    html.push_str(&escape_html("${label}"));
    html.push_str("</a>");`;
  },

  music: (node) => {
    const title = escapeRustString(node.title || "Untitled");
    const artist = escapeRustString(node.artist || "Unknown Artist");
    const src = escapeRustString(node.src || "");
    const artUrl = node.artUrl ? escapeRustString(node.artUrl) : null;
    const srcIsExternal = (node.src || "").startsWith("http://") || (node.src || "").startsWith("https://");
    const artIsExternal = (node.artUrl || "").startsWith("http://") || (node.artUrl || "").startsWith("https://");

    let srcAttr;
    if (srcIsExternal) {
      srcAttr = `
    html.push_str("<div class=\\"music-player\\" data-audio-src=\\"");
    html.push_str(&sanitize_url("${src}"));
    html.push_str("\\" data-audio-state=\\"paused\\" style=\\"display:flex;align-items:center;gap:0.75rem;padding:0.75rem;background:var(--box-bg,#f8f8f8);border:1px solid #e5e7eb;border-radius:var(--box-radius,8px)\\">");`;
    } else {
      srcAttr = `
    html.push_str("<div class=\\"music-player\\" data-audio-src=\\"/box-assets/");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("/${src}\\" data-audio-state=\\"paused\\" style=\\"display:flex;align-items:center;gap:0.75rem;padding:0.75rem;background:var(--box-bg,#f8f8f8);border:1px solid #e5e7eb;border-radius:var(--box-radius,8px)\\">");`;
    }

    let fragment = `
    // Music (Micro-Actor)${srcAttr}`;

    if (artUrl) {
      if (artIsExternal) {
        fragment += `
    html.push_str("<img src=\\"");
    html.push_str(&sanitize_url("${artUrl}"));
    html.push_str("\\" style=\\"width:64px;height:64px;object-fit:cover;border-radius:4px\\">");`;
      } else {
        fragment += `
    html.push_str("<img src=\\"/box-assets/");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("/${artUrl}\\" style=\\"width:64px;height:64px;object-fit:cover;border-radius:4px\\">");`;
      }
    }

    fragment += `
    html.push_str("<div style=\\"flex:1;min-width:0\\">");
    html.push_str("<div style=\\"font-weight:500\\">");
    html.push_str(&escape_html("${title}"));
    html.push_str("</div>");
    html.push_str("<div style=\\"font-size:0.85rem;color:#666\\">");
    html.push_str(&escape_html("${artist}"));
    html.push_str("</div></div>");
    html.push_str("<button data-audio-action=\\"toggle\\" style=\\"width:36px;height:36px;border-radius:50%;border:none;background:var(--box-accent,#2563eb);color:#fff;font-size:1rem;cursor:pointer;transition:opacity 0.15s\\">&#9654;</button>");
    html.push_str("<div class=\\"progress-bar\\" data-audio-position=\\"0\\" data-audio-duration=\\"0\\" style=\\"flex:1;height:6px;background:#e5e7eb;border-radius:3px;overflow:hidden;cursor:pointer\\">");
    html.push_str("<div class=\\"progress-fill\\" style=\\"height:100%;width:0%;background:var(--box-accent,#2563eb);border-radius:3px;transition:width 0.3s\\"></div>");
    html.push_str("</div></div>");`;

    return fragment;
  },

  actor: (node) => {
    const actorId = escapeRustString(node.actorId || "");
    const configJson = escapeRustString(escapeHtmlAttr(JSON.stringify(node.actorConfig || {})));
    return `
    // Actor mount point
    html.push_str("<div data-actor=\\"${actorId}\\" data-actor-config='${configJson}' data-actor-user=\\"");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("\\"></div>");`;
  },
};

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

function resolveTheme(theme) {
  if (!theme) return null;
  const preset = theme.preset ? THEME_PRESETS[theme.preset] : {};
  return {
    background: theme.background || preset.background || "#ffffff",
    backgroundImage: theme.backgroundImage || null,
    textColor: theme.textColor || preset.textColor || "#1a1a1a",
    accentColor: theme.accentColor || preset.accentColor || "#2563eb",
    fontFamily: theme.fontFamily || preset.fontFamily || "system-ui, sans-serif",
    borderRadius: theme.borderRadius || preset.borderRadius || "8px",
    padding: theme.padding || "1.5rem",
  };
}

function buildViewStyle(node) {
  if (!node.style) return "";
  const parts = [];
  if (node.style.background) parts.push(`background:${escapeRustString(node.style.background)}`);
  if (node.style.color) parts.push(`color:${escapeRustString(node.style.color)}`);
  if (node.style.padding) parts.push(`padding:${escapeRustString(node.style.padding)}`);
  if (node.style.borderRadius) parts.push(`border-radius:${escapeRustString(node.style.borderRadius)}`);
  if (node.style.border) parts.push(`border:${escapeRustString(node.style.border)}`);
  return parts.length > 0 ? "; " + parts.join("; ") : "";
}

export function generateBoxSource(rawSpec) {
  const validation = validateLayout(rawSpec);
  if (!validation.valid) {
    throw new Error(validation.error);
  }
  const spec = sanitizeSpec(rawSpec);

  const visibleNodes = spec.layout.filter((node) => node.visible !== false);
  const hasGrid = !!spec.grid;
  const theme = resolveTheme(spec.theme);

  // Generate View fragments with optional grid wrappers + per-View styling
  const fragments = visibleNodes.map((node, index) => {
    const inner = FRAGMENTS[node.type](node, index);
    const viewStyle = buildViewStyle(node);

    if (hasGrid && node.col != null) {
      const col = node.col;
      const cs = node.colSpan || 1;
      const row = node.row || 1;
      const rs = node.rowSpan || 1;
      // Absolute positioning derived purely from (col,row,colSpan,rowSpan)
      // and the container's CSS custom properties. Each cell is its own
      // world — its content doesn't affect any other cell's size or
      // position. Overflow scrolls inside the cell.
      const leftCalc = `calc((${col} - 1) * (var(--col-w) + var(--gap)))`;
      const topCalc = `calc((${row} - 1) * (var(--row-h) + var(--gap)))`;
      const widthCalc = `calc(${cs} * var(--col-w) + (${cs} - 1) * var(--gap))`;
      const heightCalc = `calc(${rs} * var(--row-h) + (${rs} - 1) * var(--gap))`;
      return `
    html.push_str("<div data-lb-cell style=\\"position:absolute;left:${leftCalc};top:${topCalc};width:${widthCalc};height:${heightCalc};overflow:auto${viewStyle}\\">");
${inner}
    html.push_str("</div>");`;
    }

    if (viewStyle) {
      return `
    html.push_str("<div style=\\"${viewStyle.slice(2)}\\">");
${inner}
    html.push_str("</div>");`;
    }

    return inner;
  });

  // Layout container open/close.
  //
  // Uses absolute positioning so each cell's size is completely independent
  // of its neighbors — mirrors the DSLBox editor's model exactly. No CSS
  // grid track sharing; what you sized in the editor renders at that size,
  // with `overflow:auto` on each cell handling content that exceeds.
  //
  // grid.rowHeight keeps its name for backward compat but now controls the
  // per-row pixel size. Default 80px matches the editor's CELL_H. "auto" /
  // "" / "0" fall back to 80px (absolute positioning needs a concrete value).
  let gridOpen = "";
  let gridClose = "";
  if (hasGrid) {
    const cols = spec.grid.columns || 12;
    const gap = spec.grid.gap || "1rem";
    const rowHeightRaw = spec.grid.rowHeight;
    const rowHeight = (rowHeightRaw && rowHeightRaw !== "auto" && rowHeightRaw !== "0")
      ? String(rowHeightRaw)
      : "80px";

    // Container height = max extent across all cells.
    let maxRow = 1;
    for (const node of visibleNodes) {
      const r = (node.row || 1) + (node.rowSpan || 1) - 1;
      if (r > maxRow) maxRow = r;
    }

    gridOpen = `
    html.push_str("<div class=\\"lb-layout\\" style=\\"--cols:${cols};--row-h:${rowHeight};--gap:${gap};--col-w:calc((100% - (var(--cols) - 1) * var(--gap)) / var(--cols));position:relative;width:100%;height:calc(${maxRow} * var(--row-h) + (${maxRow} - 1) * var(--gap))\\">");`;
    gridClose = `
    html.push_str("</div>");`;
  }

  // Base style block — always emitted, sets sensible defaults for the Box.
  // Theme block (below) is additive and wins where it overlaps.
  //
  // - box-sizing:border-box universally: cells with user-set padding/border
  //   don't overflow their calc'd allocation and overlap neighbors.
  // - body padding: 0.75rem inline, 2rem at the bottom → breathing room at
  //   the edges and an always-visible "end of box" gap below the last row.
  // - body margin:0: overrides the browser's default 8px.
  const baseStyleBlock = `
    html.push_str("<style>");
    html.push_str("*,*::before,*::after{box-sizing:border-box}");
    html.push_str("body{margin:0;padding:0.75rem 1rem 2rem 1rem;font-family:system-ui,sans-serif}");
    html.push_str("@media(max-width:640px){body{padding:0.5rem 0.5rem 1.5rem 0.5rem}}");
    html.push_str("</style>");`;

  // Theme CSS block
  let themeBlock = "";
  if (theme) {
    const bgIsExternal = theme.backgroundImage && (theme.backgroundImage.startsWith("http://") || theme.backgroundImage.startsWith("https://"));
    let bgImgRust = "";
    if (theme.backgroundImage) {
      if (bgIsExternal) {
        bgImgRust = `background-image:url(${escapeRustString(theme.backgroundImage)}); background-size:cover; background-position:center; `;
      } else {
        // Bundle path — resolve at runtime via username
        bgImgRust = `background-size:cover; background-position:center; `;
        // We'll handle the URL separately in Rust
      }
    }

    themeBlock = `
    html.push_str("<style>");
    html.push_str(":root{--box-bg:${escapeRustString(theme.background)};--box-text:${escapeRustString(theme.textColor)};--box-accent:${escapeRustString(theme.accentColor)};--box-font:${escapeRustString(theme.fontFamily)};--box-radius:${escapeRustString(theme.borderRadius)};}");`;

    if (theme.backgroundImage && !bgIsExternal) {
      // Bundle image — need runtime username for URL
      themeBlock += `
    html.push_str("body{background:var(--box-bg);color:var(--box-text);font-family:var(--box-font);margin:0;padding:${escapeRustString(theme.padding)};background-image:url(/box-assets/");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("/${escapeRustString(theme.backgroundImage)});background-size:cover;background-position:center;}");`;
    } else {
      themeBlock += `
    html.push_str("body{background:var(--box-bg);color:var(--box-text);font-family:var(--box-font);margin:0;padding:${escapeRustString(theme.padding)};${bgImgRust}}");`;
    }

    themeBlock += `
    html.push_str("a{color:var(--box-accent);}");
    html.push_str("img{max-width:100%;height:auto;}");
    html.push_str("@media(max-width:640px){body{padding:1rem;}.lb-layout{height:auto!important}.lb-layout>[data-lb-cell]{position:static!important;width:100%!important;height:auto!important;left:auto!important;top:auto!important;margin-bottom:var(--gap,1rem)}}");
    html.push_str("</style>");`;
  }

  return `#[allow(dead_code)]
#[path = "../../../sdk/box_sdk.rs"]
mod sdk;
#[allow(dead_code)]
#[path = "../../../sdk/escape.rs"]
mod escape;
#[allow(dead_code)]
#[path = "../../../sdk/rich.rs"]
mod rich;

use escape::{escape_html, sanitize_url};
#[allow(unused_imports)]
use rich::{render_post_content, render_embed, render_interaction_bar, render_repost_banner, render_post_article, post_has_image_embed, format_count};
use sdk::Input;

fn render_page(input: Input) -> String {
    let mut html = String::with_capacity(4096);

    html.push_str("<!DOCTYPE html><html><head>");
    html.push_str("<meta charset=\\"utf-8\\">");
    html.push_str("<meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1\\">");
    html.push_str(&format!("<title>@{}</title>", escape_html(&input.profile.username)));
    html.push_str("</head><body>");
${baseStyleBlock}
${themeBlock}
${gridOpen}
${fragments.join("\n")}
${gridClose}
    html.push_str("</body></html>");
    html
}
`;
}

/**
 * Default layout matching box_v1 behavior (no grid — backward compat).
 */
export const DEFAULT_LAYOUT = {
  boxType: "personal",
  grid: { columns: 12, gap: "1rem" },
  layout: [
    { type: "text", class: "view", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "Welcome", fontSize: "2rem", fontWeight: "bold", textAlign: "center" },
    { type: "posts", class: "view", col: 1, colSpan: 12, row: 2, rowSpan: 1 },
  ],
};

// --- CLI ---

const args = process.argv.slice(2);
if (args.length > 0) {
  const username = args[0];
  const layoutPath = join(ROOT_DIR, "data", "layouts", `${username}.json`);
  const stagingDir = join(ROOT_DIR, "boxes", "generated", "_staging", "src");

  try {
    let spec;
    try {
      const raw = await readFile(layoutPath, "utf-8");
      spec = JSON.parse(raw);
    } catch {
      console.log(`No layout found for ${username}, using default`);
      spec = DEFAULT_LAYOUT;
    }

    const source = generateBoxSource(spec);
    await mkdir(stagingDir, { recursive: true });
    await writeFile(join(stagingDir, "lib.rs"), source, "utf-8");
    console.log(`Generated lib.rs for @${username} (${spec.layout.length} nodes)`);
  } catch (e) {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
}
