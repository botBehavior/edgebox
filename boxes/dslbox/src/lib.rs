// DSLBox — WYSIWYG Visual Editor
// Platform tooling: direct-manipulation editor with live preview,
// floating toolbar, inline editing, theme overlay, undo/redo.

#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../boxes/sdk/box_sdk.rs"]
mod sdk;
#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../boxes/sdk/escape.rs"]
mod escape;

use escape::escape_html;
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LayoutNode {
    #[serde(rename = "type")]
    node_type: String,
    class: Option<String>,
    limit: Option<usize>,
    max_height: Option<String>,
    height: Option<String>,
    visible: Option<bool>,
    col: Option<u32>,
    col_span: Option<u32>,
    row: Option<u32>,
    row_span: Option<u32>,
    src: Option<String>,
    content: Option<String>,
    font_size: Option<String>,
    color: Option<String>,
    text_align: Option<String>,
    font_weight: Option<String>,
    font_style: Option<String>,
    url: Option<String>,
    label: Option<String>,
    image_url: Option<String>,
    title: Option<String>,
    artist: Option<String>,
    art_url: Option<String>,
    actor_id: Option<String>,
    actor_config: Option<serde_json::Value>,
    style: Option<serde_json::Value>,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct GridConfig {
    columns: Option<u32>,
    gap: Option<String>,
    // Minimum row height for the saved Box's CSS grid, mirrors the editor's
    // CELL_H constant so layouts visually match what the user sees during
    // editing. "auto" (or empty) opts out and falls back to intrinsic rows.
    row_height: Option<String>,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LayoutSpec {
    box_type: String,
    grid: Option<GridConfig>,
    theme: Option<serde_json::Value>,
    layout: Vec<LayoutNode>,
}

fn render_page(input: sdk::Input) -> String {
    let spec: LayoutSpec = match serde_json::from_str::<LayoutSpec>(&input.profile.bio) {
        Ok(s) => s,
        Err(_) => {
            let layout: Vec<LayoutNode> = serde_json::from_str(&input.profile.bio).unwrap_or_else(|_| {
                vec![
                    LayoutNode { node_type: "text".into(), class: Some("view".into()), limit: None, max_height: None, height: None, visible: Some(true), col: None, col_span: None, row: None, row_span: None, src: None, content: Some("Welcome".into()), font_size: Some("2rem".into()), color: None, text_align: Some("center".into()), font_weight: Some("bold".into()), font_style: None, url: None, label: None, image_url: None, title: None, artist: None, art_url: None, actor_id: None, actor_config: None, style: None },
                ]
            });
            LayoutSpec { box_type: "personal".into(), grid: Some(GridConfig { columns: Some(12), gap: Some("1rem".into()), row_height: Some("80px".into()) }), theme: None, layout }
        }
    };

    let username = escape_html(&input.profile.username);
    let spec_json = serde_json::to_string(&spec).unwrap_or_else(|_| "{}".to_string());

    // Build profile data for live preview
    let mut profile_json = String::from("{\"displayName\":");
    profile_json.push_str(&serde_json::to_string(&escape_html(&input.profile.display_name)).unwrap_or_else(|_| "\"\"".into()));
    profile_json.push_str(",\"posts\":[");
    for (i, post) in input.posts.iter().enumerate() {
        if i > 0 { profile_json.push(','); }
        profile_json.push_str("{\"title\":");
        profile_json.push_str(&serde_json::to_string(&escape_html(&post.title)).unwrap_or_else(|_| "\"\"".into()));
        profile_json.push('}');
    }
    profile_json.push_str("],\"links\":[");
    for (i, link) in input.links.iter().enumerate() {
        if i > 0 { profile_json.push(','); }
        profile_json.push_str("{\"label\":");
        profile_json.push_str(&serde_json::to_string(&escape_html(&link.label)).unwrap_or_else(|_| "\"\"".into()));
        profile_json.push_str(",\"url\":");
        profile_json.push_str(&serde_json::to_string(&escape_html(&link.url)).unwrap_or_else(|_| "\"\"".into()));
        profile_json.push('}');
    }
    profile_json.push_str("]}");

    let mut html = String::with_capacity(32768);

    // === CSS ===
    html.push_str("<style>");
    html.push_str(r#"
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,sans-serif;color:#1a1a1a;background:#f0f0f5;overflow-x:hidden}

/* Editor Chrome */
#top-bar{display:flex;align-items:center;gap:0.75rem;padding:0.5rem 1rem;background:#fff;border-bottom:1px solid #e0e0e0;position:sticky;top:0;z-index:100}
#top-bar h1{font-size:1rem;font-weight:600;flex:1}
#top-bar a{color:#2563eb;text-decoration:none;font-size:0.85rem}
#top-bar button{padding:0.35rem 0.75rem;border:1px solid #ccc;border-radius:6px;background:#fff;cursor:pointer;font-size:0.85rem}
#top-bar button:hover{background:#f5f5f5}
.btn-save{background:#2563eb!important;color:#fff!important;border:none!important;font-weight:500}
.btn-save:hover{background:#1d4ed8!important}
.btn-theme{font-size:1rem!important;padding:0.3rem 0.6rem!important}

/* Theme Overlay */
#theme-panel{position:sticky;top:45px;z-index:99;background:#fff;border-bottom:1px solid #e0e0e0;padding:0;overflow:hidden;max-height:0;transition:max-height 0.3s,padding 0.3s}
#theme-panel.open{max-height:200px;padding:0.75rem 1rem}
.preset-grid{display:flex;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.75rem}
.preset-swatch{width:48px;height:32px;border:2px solid #ddd;border-radius:6px;cursor:pointer;display:flex;align-items:flex-end;justify-content:center;font-size:0.5rem;font-weight:600;color:#fff;text-shadow:0 1px 2px rgba(0,0,0,0.5);overflow:hidden;transition:border-color 0.15s}
.preset-swatch.active{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,0.3)}
.preset-swatch:hover{border-color:#999}
.theme-controls{display:flex;gap:1rem;flex-wrap:wrap;align-items:center;font-size:0.85rem}
.theme-controls label{font-weight:500;margin-right:0.25rem}
.theme-controls input[type=color]{width:28px;height:24px;border:1px solid #ccc;border-radius:3px;cursor:pointer;padding:0}
.theme-controls select{border:1px solid #ccc;border-radius:4px;padding:0.15rem 0.3rem;font-size:0.85rem}

/* Canvas */
#canvas-wrap{margin:1rem;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08)}
#canvas{--box-bg:#fff;--box-text:#1a1a1a;--box-accent:#2563eb;--box-font:system-ui,sans-serif;--box-radius:8px;position:relative;min-height:400px;background:var(--box-bg);color:var(--box-text);font-family:var(--box-font);background-size:cover;background-position:center}
.grid-line{position:absolute;top:0;bottom:0;width:1px;background:rgba(0,0,0,0.04);pointer-events:none;z-index:0}
.grid-row-line{position:absolute;left:0;right:0;height:1px;background:rgba(0,0,0,0.04);pointer-events:none;z-index:0}

/* View Blocks */
.view-block{position:absolute;z-index:1;cursor:grab;user-select:none;border:2px solid transparent;border-radius:var(--box-radius);transition:border-color 0.15s,box-shadow 0.15s;overflow:hidden}
.view-block:hover{border-color:rgba(37,99,235,0.25)}
.view-block.selected{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,0.15)}
.view-block.dragging{opacity:0.7;cursor:grabbing;z-index:10}
.view-block .view-content{position:absolute;inset:0;overflow:hidden;pointer-events:none}
.view-block.selected .view-content{pointer-events:auto}
.view-type-badge{position:absolute;top:4px;right:4px;background:rgba(0,0,0,0.4);color:#fff;font-size:0.55rem;padding:1px 5px;border-radius:3px;text-transform:uppercase;letter-spacing:0.5px;z-index:3;opacity:0;transition:opacity 0.15s}
.view-block:hover .view-type-badge,.view-block.selected .view-type-badge{opacity:1}
.resize-handle{position:absolute;width:12px;height:12px;z-index:4;opacity:0;transition:opacity 0.15s}
.view-block.selected .resize-handle{opacity:1}
.rh-br{right:0;bottom:0;cursor:nwse-resize;background:linear-gradient(135deg,transparent 50%,#2563eb 50%);border-radius:0 0 4px 0}
.rh-bl{left:0;bottom:0;cursor:nesw-resize;background:linear-gradient(-135deg,transparent 50%,#2563eb 50%);border-radius:0 0 0 4px}
.rh-tr{right:0;top:0;cursor:nesw-resize;background:linear-gradient(-45deg,transparent 50%,#2563eb 50%);border-radius:0 4px 0 0}
.rh-tl{left:0;top:0;cursor:nwse-resize;background:linear-gradient(45deg,transparent 50%,#2563eb 50%);border-radius:4px 0 0 0}

/* Floating Toolbar */
#floating-toolbar{position:fixed;z-index:50;background:#fff;border:1px solid #e0e0e0;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,0.15);padding:4px;display:none}
#floating-toolbar.active{display:block}
.ft-tier1{display:flex;align-items:center;gap:2px}
.ft-tier2{display:none;padding:8px 4px 4px;border-top:1px solid #eee;margin-top:4px}
.ft-tier2.open{display:block}
.ft-row{display:flex;align-items:center;gap:6px;margin-bottom:6px;font-size:0.8rem;flex-wrap:wrap}
.ft-row:last-child{margin-bottom:0}
.ft-row label{font-weight:500;min-width:50px;color:#666;font-size:0.75rem}
.ft-btn{width:28px;height:28px;border:none;border-radius:6px;background:transparent;cursor:pointer;font-size:0.85rem;display:flex;align-items:center;justify-content:center;color:#444}
.ft-btn:hover{background:#f0f0f0}
.ft-btn.active{background:#e8e8ff;color:#2563eb}
.ft-btn.danger{color:#dc2626}
.ft-btn.danger:hover{background:#fef2f2}
.ft-sep{width:1px;height:20px;background:#e0e0e0;margin:0 2px}
.ft-input{border:1px solid #ddd;border-radius:4px;padding:2px 6px;font-size:0.8rem;width:80px}
.ft-select{border:1px solid #ddd;border-radius:4px;padding:2px 4px;font-size:0.8rem}
.ft-color{width:24px;height:24px;border:1px solid #ddd;border-radius:4px;cursor:pointer;padding:0}

/* Add Picker */
#add-picker{position:absolute;z-index:50;background:#fff;border:1px solid #e0e0e0;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,0.18);padding:10px 12px;display:none;min-width:260px}
#add-picker.active{display:block}
.ap-group-label{font-size:0.7rem;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:#999;padding:6px 2px 4px 2px}
.ap-group{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:4px}
.ap-card{display:flex;flex-direction:column;align-items:center;gap:4px;padding:10px 6px;border-radius:8px;cursor:pointer;transition:background 0.15s;min-width:56px}
.ap-card:hover{background:#f0f0ff}
.ap-icon{font-size:1.2rem;width:32px;height:32px;display:flex;align-items:center;justify-content:center;background:#f5f5f5;border-radius:8px}
.ap-label{font-size:0.7rem;font-weight:500;color:#666;text-align:center}

/* Status */
#status{padding:0.5rem 1rem;font-size:0.85rem;min-height:1.5em;text-align:center}

/* Style section class (for test compat) */
.style-section{}

/* Actor Search Overlay */
#actor-search{position:fixed;z-index:200;background:#fff;border:1px solid #e0e0e0;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,0.2);width:320px;max-height:400px;display:none;flex-direction:column;overflow:hidden}
#actor-search.active{display:flex}
#actor-search-input{border:none;outline:none;padding:0.75rem 1rem;font-size:0.9rem;border-bottom:1px solid #e5e7eb;font-family:inherit}
#actor-search-input::placeholder{color:#9ca3af}
#actor-search-list{overflow-y:auto;max-height:320px;padding:4px}
.as-item{display:flex;flex-direction:column;padding:0.5rem 0.75rem;border-radius:8px;cursor:pointer;gap:2px}
.as-item:hover,.as-item.selected{background:#f0f0ff}
.as-item-name{font-size:0.85rem;font-weight:600;color:#1a1a1a}
.as-item-desc{font-size:0.7rem;color:#6b7280;line-height:1.3}
.as-item-meta{display:flex;gap:4px;flex-wrap:wrap;margin-top:2px}
.as-tag{font-size:0.6rem;padding:1px 6px;border-radius:10px;background:#f3f4f6;color:#6b7280}
.as-tag.class-tag{background:#e8e8ff;color:#4338ca}
.as-empty{padding:1rem;text-align:center;color:#9ca3af;font-size:0.8rem}
"#);
    html.push_str("</style>");

    // === HTML Structure ===

    // Top bar
    html.push_str(&format!(
        r#"<div id="top-bar"><h1>Edit @{}</h1><button class="btn-theme" onclick="toggleTheme()" title="Theme">&#127912;</button><button onclick="showAddPickerCenter()" title="Add View" style="font-size:1.1rem">&#10010;</button><a href="/@{}">Preview &#8594;</a><button class="btn-save" onclick="save()">Save</button></div>"#,
        username, escape_html(&input.profile.username)
    ));

    // Theme overlay (id=theme-panel for test compat, contains "Theme Settings" text)
    html.push_str(r#"<div id="theme-panel"><div style="font-size:0.75rem;color:#888;margin-bottom:0.5rem">Theme Settings</div><div class="preset-grid" id="presets"></div><div class="theme-controls" id="theme-ctrls"></div></div>"#);

    // Canvas
    html.push_str(r#"<div id="canvas-wrap"><div id="canvas"></div></div>"#);

    // Floating toolbar
    html.push_str(r#"<div id="floating-toolbar"></div>"#);

    // Add picker
    html.push_str(r#"<div id="add-picker"></div>"#);
    html.push_str(r#"<div id="actor-search"><input id="actor-search-input" type="text" placeholder="Search actors..." autocomplete="off"><div id="actor-search-list"></div></div>"#);

    // Status
    html.push_str(r#"<div id="status"></div>"#);

    // Data
    html.push_str(&format!(
        r#"<script id="dsl-state" type="application/json">{}</script>"#,
        spec_json.replace('<', "\\u003c")
    ));
    html.push_str(&format!(
        r#"<script id="dsl-profile" type="application/json">{}</script>"#,
        profile_json.replace('<', "\\u003c")
    ));

    // === INLINE JS ===
    html.push_str("<script>");
    html.push_str("const USERNAME='");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("';");
    html.push_str(r##"
(function(){
const CELL_H=80;
// Gap between cells, matching the saved Box's grid.gap. The editor used to
// tile cells with no gap, so the saved Box looked "looser" with its 1rem gap
// between cells. Reading gap from the spec keeps editor ↔ saved Box in sync.
function gapPx(){
  const g = (state&&state.spec&&state.spec.grid&&state.spec.grid.gap)||'1rem';
  const m = String(g).match(/^([\d.]+)(rem|px)?$/);
  if (!m) return 16;
  const n = parseFloat(m[1]);
  return m[2] === 'px' ? n : n * 16; // rem default
}
const state={
  spec:JSON.parse(document.getElementById('dsl-state').textContent),
  profile:JSON.parse(document.getElementById('dsl-profile').textContent),
  selected:-1,
  editing:false,
  themeOpen:false,
  undoStack:[],
  redoStack:[],
  dragState:null,
  resizeState:null
};
if(!state.spec.grid)state.spec.grid={columns:12,gap:'1rem',rowHeight:'80px'};
// Backfill rowHeight on layouts saved before the field existed so they match the editor.
if(state.spec.grid&&state.spec.grid.rowHeight==null)state.spec.grid.rowHeight='80px';
if(!state.spec.theme)state.spec.theme={};
const COLS=state.spec.grid.columns||12;

// Auto-assign grid positions
let autoRow=1;
state.spec.layout.forEach(n=>{
  if(n.col==null){n.col=1;n.colSpan=COLS;n.row=autoRow;n.rowSpan=1;autoRow++}
  if(!n.colSpan)n.colSpan=COLS;if(!n.row)n.row=1;if(!n.rowSpan)n.rowSpan=1;
});

const PRESETS={
  light:{background:'#ffffff',textColor:'#1a1a1a',accentColor:'#2563eb',fontFamily:'system-ui, sans-serif',borderRadius:'8px'},
  dark:{background:'#1a1a2e',textColor:'#e0e0e0',accentColor:'#e94560',fontFamily:'system-ui, sans-serif',borderRadius:'8px'},
  warm:{background:'#faf5f0',textColor:'#3d2c1e',accentColor:'#c75c2e',fontFamily:'Georgia, serif',borderRadius:'6px'},
  neon:{background:'#0a0a0a',textColor:'#00ff88',accentColor:'#ff00ff',fontFamily:'monospace',borderRadius:'4px'},
  minimal:{background:'#f8f8f8',textColor:'#333333',accentColor:'#333333',fontFamily:'system-ui, sans-serif',borderRadius:'0px'}
};

// === State Management ===
function snapshot(){
  state.undoStack.push(JSON.stringify(state.spec));
  state.redoStack=[];
  if(state.undoStack.length>50)state.undoStack.shift();
}
function undo(){
  if(!state.undoStack.length)return;
  state.redoStack.push(JSON.stringify(state.spec));
  state.spec=JSON.parse(state.undoStack.pop());
  state.selected=-1;
  renderCanvas();hideToolbar();
}
function redo(){
  if(!state.redoStack.length)return;
  state.undoStack.push(JSON.stringify(state.spec));
  state.spec=JSON.parse(state.redoStack.pop());
  state.selected=-1;
  renderCanvas();hideToolbar();
}

// === Theme ===
function resolveTheme(){
  const t=state.spec.theme||{};
  const p=t.preset?PRESETS[t.preset]:{};
  return{
    background:t.background||p.background||'#ffffff',
    textColor:t.textColor||p.textColor||'#1a1a1a',
    accentColor:t.accentColor||p.accentColor||'#2563eb',
    fontFamily:t.fontFamily||p.fontFamily||'system-ui, sans-serif',
    borderRadius:t.borderRadius||p.borderRadius||'8px',
    backgroundImage:t.backgroundImage||null
  };
}

function updateTheme(){
  const c=document.getElementById('canvas');
  const t=resolveTheme();
  c.style.setProperty('--box-bg',t.background);
  c.style.setProperty('--box-text',t.textColor);
  c.style.setProperty('--box-accent',t.accentColor);
  c.style.setProperty('--box-font',t.fontFamily);
  c.style.setProperty('--box-radius',t.borderRadius);
  c.style.background=t.background;
  if(t.backgroundImage){
    c.style.backgroundImage='url(/box-assets/'+USERNAME+'/'+t.backgroundImage+')';
    c.style.backgroundSize='cover';c.style.backgroundPosition='center';
  }else{c.style.backgroundImage='none';}
}

function renderThemeUI(){
  const t=state.spec.theme||{};
  const rt=resolveTheme();
  let ph='';
  for(const[name,p]of Object.entries(PRESETS)){
    const act=t.preset===name?' active':'';
    ph+='<div class="preset-swatch'+act+'" style="background:'+p.background+';border-color:'+(act?'#2563eb':p.accentColor)+'" onclick="applyPreset(\''+name+'\')"><span style="color:'+p.accentColor+'">'+name+'</span></div>';
  }
  document.getElementById('presets').innerHTML=ph;
  let ch='<label>Bg</label><input type="color" value="'+rt.background+'" onchange="setTheme(\'background\',this.value)">';
  ch+='<label>Text</label><input type="color" value="'+rt.textColor+'" onchange="setTheme(\'textColor\',this.value)">';
  ch+='<label>Accent</label><input type="color" value="'+rt.accentColor+'" onchange="setTheme(\'accentColor\',this.value)">';
  ch+='<label>Font</label><select onchange="setTheme(\'fontFamily\',this.value)">';
  ['system-ui, sans-serif','Georgia, serif','monospace','Courier New, monospace','Verdana, sans-serif'].forEach(f=>{
    ch+='<option value="'+f+'"'+(rt.fontFamily===f?' selected':'')+'>'+f.split(',')[0]+'</option>';
  });
  ch+='</select>';
  ch+='<label>Radius</label><input type="range" min="0" max="20" value="'+parseInt(rt.borderRadius)+'" oninput="setTheme(\'borderRadius\',this.value+\'px\')" style="width:60px">';
  document.getElementById('theme-ctrls').innerHTML=ch;
}

window.toggleTheme=function(){
  state.themeOpen=!state.themeOpen;
  document.getElementById('theme-panel').classList.toggle('open',state.themeOpen);
  if(state.themeOpen)renderThemeUI();
};
window.applyPreset=function(name){
  snapshot();
  state.spec.theme={preset:name,...PRESETS[name]};
  updateTheme();renderThemeUI();
};
window.setTheme=function(key,val){
  snapshot();
  state.spec.theme[key]=val;delete state.spec.theme.preset;
  updateTheme();renderThemeUI();
};

// === Helpers ===
function esc(s){const d=document.createElement('div');d.textContent=s;return d.innerHTML}
function maxRow(){let m=4;state.spec.layout.forEach(n=>{if(n.visible!==false)m=Math.max(m,(n.row||1)+(n.rowSpan||1)-1)});return m+1}
function cellW(){
  const w = document.getElementById('canvas').offsetWidth;
  const gap = gapPx();
  return (w - (COLS - 1) * gap) / COLS;
}
function colStride(){return cellW() + gapPx();}
function rowStride(){return CELL_H + gapPx();}
function isOccupied(col,row,cs,rs,skip){
  for(let i=0;i<state.spec.layout.length;i++){
    if(i===skip||state.spec.layout[i].visible===false)continue;
    const n=state.spec.layout[i];
    const nc=n.col||1,nr=n.row||1,ncs=n.colSpan||1,nrs=n.rowSpan||1;
    if(col<nc+ncs&&col+cs>nc&&row<nr+nrs&&row+rs>nr)return true;
  }return false;
}

// === View Content Rendering ===
function viewContent(n){
  const s=n.style||{};
  switch(n.type){
    case'text':{
      const st=[];
      if(n.fontSize)st.push('font-size:'+n.fontSize);
      if(n.color)st.push('color:'+n.color);
      else st.push('color:var(--box-text)');
      if(n.textAlign)st.push('text-align:'+n.textAlign);
      if(n.fontWeight)st.push('font-weight:'+n.fontWeight);
      if(n.fontStyle)st.push('font-style:'+n.fontStyle);
      st.push('padding:8px;word-break:break-word');
      return '<div data-view-text style="'+st.join(';')+'">'+(n.content?esc(n.content):'<span style="color:#bbb;font-style:italic">Click to edit text...</span>')+'</div>';
    }
    case'image':
      if(n.src){
        const url=n.src.startsWith('http')?n.src:'/box-assets/'+USERNAME+'/'+n.src;
        return '<img src="'+esc(url)+'" style="width:100%;height:100%;object-fit:cover" onerror="this.style.display=\'none\'">';
      }
      return '<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;background:var(--box-bg);color:#ccc;font-size:2rem">&#128247;</div>';
    case'banner':{
      const burl=state.profile.bannerUrl||'';
      if(burl){
        return '<img src="'+esc(burl)+'" style="width:100%;height:100%;object-fit:cover;border-radius:var(--box-radius)" onerror="this.style.display=\'none\'">';
      }
      return '<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;background:linear-gradient(135deg,#667eea,#764ba2);color:#fff;font-size:0.85rem;border-radius:var(--box-radius)">Banner (set on your atproto profile)</div>';
    }
    case'identity':{
      const p=state.profile||{};
      const burl=p.bannerUrl||'';
      const aurl=p.avatarUrl||'';
      const name=p.displayName||USERNAME||'Display name';
      const handle=USERNAME||'handle';
      const bio=p.bio||'';
      const followers=p.followersCount!=null?p.followersCount:123;
      const follows=p.followsCount!=null?p.followsCount:456;
      const posts=p.postsCount!=null?p.postsCount:(p.posts||[]).length;
      let h='<div style="display:flex;flex-direction:column;width:100%;height:100%;border:1px solid rgba(0,0,0,0.08);border-radius:var(--box-radius);overflow:hidden;background:var(--box-bg,#fff)">';
      h+='<div style="aspect-ratio:3/1;max-height:40%;flex-shrink:0;overflow:hidden;'+(burl?'':'background:linear-gradient(135deg,#667eea,#764ba2)')+'">';
      if(burl)h+='<img src="'+esc(burl)+'" style="width:100%;height:100%;object-fit:cover;display:block" onerror="this.style.display=\'none\'">';
      h+='</div>';
      if(aurl){h+='<img src="'+esc(aurl)+'" style="width:48px;height:48px;border-radius:50%;border:2px solid #fff;margin:-24px 0 0 10px;object-fit:cover;background:#eee;display:block;position:relative;z-index:2;flex-shrink:0" onerror="this.style.display=\'none\'">';}
      else{h+='<div style="width:48px;height:48px;border-radius:50%;border:2px solid #fff;margin:-24px 0 0 10px;background:#ddd;position:relative;z-index:2;flex-shrink:0"></div>';}
      h+='<div style="padding:4px 10px 10px 10px;flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column;gap:2px">';
      h+='<div style="font-weight:600;font-size:0.95rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--box-text)">'+esc(name)+'</div>';
      h+='<div style="font-size:0.75rem;color:#888">@'+esc(handle)+'</div>';
      if(bio)h+='<div style="font-size:0.75rem;color:var(--box-text);margin-top:4px;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">'+esc(bio)+'</div>';
      h+='<div style="display:flex;gap:8px;font-size:0.7rem;color:#888;margin-top:6px"><span><strong style="color:var(--box-text)">'+followers+'</strong> followers</span><span><strong style="color:var(--box-text)">'+follows+'</strong> following</span><span><strong style="color:var(--box-text)">'+posts+'</strong> posts</span></div>';
      h+='</div></div>';
      return h;
    }
    case'feed':{
      const tabs=['Posts','Replies','Media','Likes'];
      const activeName=n.defaultTab?n.defaultTab.charAt(0).toUpperCase()+n.defaultTab.slice(1):'Posts';
      const posts=state.profile.posts||[];
      let h='<div style="display:flex;flex-direction:column;height:100%;padding:4px 6px;font-size:0.75rem">';
      h+='<div style="display:flex;gap:4px;border-bottom:1px solid rgba(0,0,0,0.1);padding-bottom:4px;flex-shrink:0">';
      tabs.forEach(t=>{
        const active=t===activeName;
        h+='<span style="padding:2px 6px;color:'+(active?'var(--box-text)':'#888')+';font-weight:'+(active?'600':'400')+';border-bottom:2px solid '+(active?'var(--box-accent,#3b82f6)':'transparent')+';margin-bottom:-5px">'+t+'</span>';
      });
      h+='</div><div style="padding:6px 2px;flex:1;min-height:0;overflow:hidden">';
      posts.slice(0,3).forEach((p,i)=>{
        h+='<div style="padding:3px 0;'+(i===0?'font-weight:600':'')+';white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--box-text)">'+esc(p.title)+'</div>';
      });
      if(!posts.length)h+='<div style="color:#bbb;font-style:italic">No posts yet</div>';
      h+='</div></div>';
      return h;
    }
    case'posts':{
      let h='<div style="padding:8px;font-size:0.8rem;height:100%;overflow:hidden">';
      const posts=state.profile.posts||[];
      const lim=n.limit||posts.length;
      posts.slice(0,Math.min(lim,3)).forEach((p,i)=>{
        h+='<div style="padding:2px 0;'+(i===0?'font-weight:600':'')+';white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--box-text)">'+esc(p.title)+'</div>';
      });
      if(posts.length>3)h+='<div style="color:#999;font-size:0.75rem">+'+(posts.length-3)+' more</div>';
      if(!posts.length)h+='<div style="color:#bbb;font-style:italic">No posts yet</div>';
      h+='</div>';return h;
    }
    case'link':{
      let h='<div style="padding:8px">';
      if(n.imageUrl){
        const url=n.imageUrl.startsWith('http')?n.imageUrl:'/box-assets/'+USERNAME+'/'+n.imageUrl;
        h+='<img src="'+esc(url)+'" style="width:100%;height:60%;object-fit:cover;border-radius:4px;margin-bottom:4px" onerror="this.style.display=\'none\'">';
      }
      h+='<div style="color:var(--box-accent);font-size:0.85rem;text-decoration:underline;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+(n.label?esc(n.label):n.url?esc(n.url):'Link')+'</div>';
      h+='</div>';return h;
    }
    case'music':
      return '<div style="display:flex;align-items:center;gap:8px;padding:8px;background:rgba(0,0,0,0.03);border-radius:var(--box-radius)"><div style="width:28px;height:28px;border-radius:50%;background:var(--box-accent);color:#fff;display:flex;align-items:center;justify-content:center;font-size:0.7rem">&#9654;</div><div style="flex:1;min-width:0;font-size:0.8rem"><div style="font-weight:500">'+(n.title?esc(n.title):'Untitled')+'</div><div style="color:#888;font-size:0.7rem">'+(n.artist?esc(n.artist):'Artist')+'</div></div></div>';
    case'actor':
      return '<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;background:rgba(0,0,0,0.03);color:#888;font-size:0.8rem">&#9881; '+(n.actorId?esc(n.actorId):'Actor')+'</div>';
    default:
      return '<div style="display:flex;align-items:center;justify-content:center;color:#ccc">'+esc(n.type)+'</div>';
  }
}

// === Canvas Rendering ===
function renderCanvas(){
  const canvas=document.getElementById('canvas');
  const rows=maxRow();
  const gap=gapPx();
  canvas.style.height=(rows*CELL_H + (rows-1)*gap)+'px';
  const cw=cellW();
  const colS=colStride();
  const rowS=rowStride();
  let h='';

  // Grid lines — draw at column/row boundaries (including the gap line).
  for(let c=1;c<COLS;c++)h+='<div class="grid-line" style="left:'+(c*colS - gap/2)+'px"></div>';
  for(let r=1;r<rows;r++)h+='<div class="grid-row-line" style="top:'+(r*rowS - gap/2)+'px"></div>';

  // View blocks
  state.spec.layout.forEach((n,i)=>{
    if(n.visible===false)return;
    const col=n.col||1,row=n.row||1,cs=n.colSpan||COLS,rs=n.rowSpan||1;
    const sel=i===state.selected?' selected':'';
    const vs=n.style||{};
    let inlineStyle='left:'+((col-1)*colS)+'px;top:'+((row-1)*rowS)+'px;width:'+(cs*cw + (cs-1)*gap)+'px;height:'+(rs*CELL_H + (rs-1)*gap)+'px';
    if(vs.background)inlineStyle+=';background:'+vs.background;
    if(vs.color)inlineStyle+=';color:'+vs.color;
    if(vs.padding)inlineStyle+=';padding:'+vs.padding;
    if(vs.borderRadius)inlineStyle+=';border-radius:'+vs.borderRadius;
    if(vs.border)inlineStyle+=';border:'+vs.border;

    h+='<div class="view-block'+sel+'" data-index="'+i+'" style="'+inlineStyle+'">';
    h+='<span class="view-type-badge">'+n.type+'</span>';
    h+='<div class="view-content">'+viewContent(n)+'</div>';
    h+='<div class="resize-handle rh-br" data-corner="br"></div>';
    h+='<div class="resize-handle rh-bl" data-corner="bl"></div>';
    h+='<div class="resize-handle rh-tr" data-corner="tr"></div>';
    h+='<div class="resize-handle rh-tl" data-corner="tl"></div>';
    h+='</div>';
  });

  canvas.innerHTML=h;
  updateTheme();

  // Wire mousedown on view blocks
  canvas.querySelectorAll('.view-block').forEach(el=>{
    el.addEventListener('mousedown',function(e){
      const i=+el.dataset.index;
      if(e.target.classList.contains('resize-handle')){
        e.preventDefault();
        const n=state.spec.layout[i];
        const corner=e.target.dataset.corner||'br';
        snapshot();
        state.resizeState={index:i,startX:e.clientX,startY:e.clientY,origCol:n.col||1,origRow:n.row||1,origCS:n.colSpan||COLS,origRS:n.rowSpan||1,corner:corner};
        el.classList.add('dragging');
        return;
      }
      state.selected=i;
      renderCanvas();
      showToolbar();
      e.preventDefault();
      const n=state.spec.layout[i];
      snapshot();
      state.dragState={index:i,startX:e.clientX,startY:e.clientY,origCol:n.col||1,origRow:n.row||1};
      el.classList.add('dragging');
    });
  });
}

function updateView(i){
  const el=document.querySelector('.view-block[data-index="'+i+'"]');
  if(!el)return;
  const n=state.spec.layout[i];
  el.querySelector('.view-content').innerHTML=viewContent(n);
}

// === Floating Toolbar (Two-Tier) ===
function showToolbar(){
  if(state.selected<0){hideToolbar();return}
  const ft=document.getElementById('floating-toolbar');
  const block=document.querySelector('.view-block[data-index="'+state.selected+'"]');
  if(!block){hideToolbar();return}
  const n=state.spec.layout[state.selected];
  const rect=block.getBoundingClientRect();
  const si=state.selected;
  const vs=n.style||{};

  // === Tier 1: Quick actions ===
  let t1='<div class="ft-tier1">';

  if(n.type==='text'){
    t1+='<button class="ft-btn'+(n.fontWeight==='bold'?' active':'')+'" onclick="toggleProp('+si+',\'fontWeight\',\'bold\')" title="Bold"><b>B</b></button>';
    t1+='<button class="ft-btn'+(n.fontStyle==='italic'?' active':'')+'" onclick="toggleProp('+si+',\'fontStyle\',\'italic\')" title="Italic"><i>I</i></button>';
    t1+='<select class="ft-select" onchange="setProp('+si+',\'textAlign\',this.value||undefined)"><option value="">&#8676;</option><option value="center"'+(n.textAlign==='center'?' selected':'')+'>&#8596;</option><option value="right"'+(n.textAlign==='right'?' selected':'')+'>&#8677;</option></select>';
    t1+='<select class="ft-select" onchange="setProp('+si+',\'fontSize\',this.value||undefined)"><option value="">Size</option><option value="0.85rem"'+(n.fontSize==='0.85rem'?' selected':'')+'>S</option><option value="1rem"'+(n.fontSize==='1rem'?' selected':'')+'>M</option><option value="1.5rem"'+(n.fontSize==='1.5rem'?' selected':'')+'>L</option><option value="2rem"'+(n.fontSize==='2rem'?' selected':'')+'>XL</option><option value="3rem"'+(n.fontSize==='3rem'?' selected':'')+'>3X</option></select>';
    t1+='<input type="color" class="ft-color" value="'+(n.color||vs.color||'#000000')+'" onchange="setProp('+si+',\'color\',this.value)" title="Text color">';
  }
  if(n.type==='image'){
    t1+='<label class="ft-btn" title="Upload image" style="position:relative;overflow:hidden">&#128247;<input type="file" accept="image/*" style="position:absolute;opacity:0;inset:0;cursor:pointer" onchange="uploadFile('+si+',\'src\',this.files[0])"></label>';
  }
  if(n.type==='music'){
    t1+='<label class="ft-btn" title="Upload audio" style="position:relative;overflow:hidden">&#127925;<input type="file" accept="audio/*" style="position:absolute;opacity:0;inset:0;cursor:pointer" onchange="uploadFile('+si+',\'src\',this.files[0])"></label>';
    t1+='<label class="ft-btn" title="Upload art" style="position:relative;overflow:hidden">&#128247;<input type="file" accept="image/*" style="position:absolute;opacity:0;inset:0;cursor:pointer" onchange="uploadFile('+si+',\'artUrl\',this.files[0])"></label>';
  }
  if(n.type==='link'){
    t1+='<label class="ft-btn" title="Upload image" style="position:relative;overflow:hidden">&#128247;<input type="file" accept="image/*" style="position:absolute;opacity:0;inset:0;cursor:pointer" onchange="uploadFile('+si+',\'imageUrl\',this.files[0])"></label>';
  }

  t1+='<div class="ft-sep"></div>';
  t1+='<input type="color" class="ft-color" value="'+(vs.background||'#ffffff')+'" onchange="setViewStyle('+si+',\'background\',this.value)" title="Bg color">';
  t1+='<div class="ft-sep"></div>';
  t1+='<button class="ft-btn danger" onclick="removeView('+si+')" title="Delete">&#128465;</button>';
  t1+='<button class="ft-btn" onclick="document.querySelector(\'.ft-tier2\').classList.toggle(\'open\')" title="More options">&#8943;</button>';
  t1+='</div>';

  // === Tier 2: Advanced controls ===
  let t2='<div class="ft-tier2"><span class="style-section"></span>';

  // Type-specific content fields
  if(n.type==='text'){
    t2+='<div class="ft-row"><label>Content</label><textarea class="ft-input" style="width:100%;min-height:40px;resize:vertical" onchange="setProp('+si+',\'content\',this.value)">'+(n.content||'').replace(/</g,'&lt;').replace(/>/g,'&gt;')+'</textarea></div>';
  }
  if(n.type==='image'){
    t2+='<div class="ft-row"><label>URL</label><input class="ft-input" style="flex:1" type="text" value="'+(n.src||'').replace(/"/g,'&quot;')+'" placeholder="https://... or assets/..." onchange="setProp('+si+',\'src\',this.value)"></div>';
  }
  if(n.type==='music'){
    t2+='<div class="ft-row"><label>Title</label><input class="ft-input" style="flex:1" value="'+(n.title||'').replace(/"/g,'&quot;')+'" onchange="setProp('+si+',\'title\',this.value)"></div>';
    t2+='<div class="ft-row"><label>Artist</label><input class="ft-input" style="flex:1" value="'+(n.artist||'').replace(/"/g,'&quot;')+'" onchange="setProp('+si+',\'artist\',this.value)"></div>';
    t2+='<div class="ft-row"><label>Audio</label><input class="ft-input" style="flex:1" value="'+(n.src||'').replace(/"/g,'&quot;')+'" placeholder="assets/song.mp3" onchange="setProp('+si+',\'src\',this.value)"></div>';
    t2+='<div class="ft-row"><label>Art URL</label><input class="ft-input" style="flex:1" value="'+(n.artUrl||'').replace(/"/g,'&quot;')+'" placeholder="assets/cover.jpg" onchange="setProp('+si+',\'artUrl\',this.value)"></div>';
  }
  if(n.type==='link'){
    t2+='<div class="ft-row"><label>Label</label><input class="ft-input" style="flex:1" value="'+(n.label||'').replace(/"/g,'&quot;')+'" onchange="setProp('+si+',\'label\',this.value)"></div>';
    t2+='<div class="ft-row"><label>URL</label><input class="ft-input" style="flex:1" value="'+(n.url||'').replace(/"/g,'&quot;')+'" placeholder="https://..." onchange="setProp('+si+',\'url\',this.value)"></div>';
    t2+='<div class="ft-row"><label>Image</label><input class="ft-input" style="flex:1" value="'+(n.imageUrl||'').replace(/"/g,'&quot;')+'" placeholder="Optional image URL" onchange="setProp('+si+',\'imageUrl\',this.value)"></div>';
  }
  if(n.type==='actor'){
    t2+='<div class="ft-row"><label>Actor ID</label><input class="ft-input" style="flex:1" value="'+(n.actorId||'').replace(/"/g,'&quot;')+'" placeholder="tictactoe" onchange="setProp('+si+',\'actorId\',this.value)"></div>';
    t2+='<div class="ft-row"><label>Config</label><input class="ft-input" style="flex:1" value="'+JSON.stringify(n.actorConfig||{}).replace(/"/g,'&quot;')+'" onchange="try{setProp('+si+',\'actorConfig\',JSON.parse(this.value))}catch(e){}"></div>';
  }
  if(n.type==='posts'){
    t2+='<div class="ft-row"><label>Limit</label><input class="ft-input" type="number" min="1" max="100" value="'+(n.limit||'')+'" placeholder="All" onchange="setProp('+si+',\'limit\',this.value?+this.value:undefined)" style="width:60px" title="Max number of posts to render; blank = all">';
    t2+='<label>Max height</label><input class="ft-input" value="'+(n.maxHeight||'').replace(/"/g,'&quot;')+'" placeholder="e.g. 400px" onchange="setProp('+si+',\'maxHeight\',this.value||undefined)" style="width:90px" title="If set, posts scroll inside this height"></div>';
  }
  if(n.type==='feed'){
    const cur=n.defaultTab||'posts';
    const opt=(v,l)=>'<option value="'+v+'"'+(cur===v?' selected':'')+'>'+l+'</option>';
    t2+='<div class="ft-row"><label>Default tab</label><select class="ft-select" onchange="setProp('+si+',\'defaultTab\',this.value)" title="Which tab is active on page load">'+opt('posts','Posts')+opt('replies','Replies')+opt('media','Media')+opt('likes','Likes')+'</select></div>';
  }

  // Style controls (all types)
  t2+='<div class="ft-row"><label>Padding</label><select class="ft-select" onchange="setViewStyle('+si+',\'padding\',this.value||undefined)"><option value="">None</option><option value="0.5rem"'+(vs.padding==='0.5rem'?' selected':'')+'>S</option><option value="1rem"'+(vs.padding==='1rem'?' selected':'')+'>M</option><option value="1.5rem"'+(vs.padding==='1.5rem'?' selected':'')+'>Lg</option><option value="2rem"'+(vs.padding==='2rem'?' selected':'')+'>XL</option></select>';
  t2+='<label>Radius</label><select class="ft-select" onchange="setViewStyle('+si+',\'borderRadius\',this.value||undefined)"><option value="">Theme</option><option value="0px"'+(vs.borderRadius==='0px'?' selected':'')+'>0</option><option value="4px"'+(vs.borderRadius==='4px'?' selected':'')+'>S</option><option value="8px"'+(vs.borderRadius==='8px'?' selected':'')+'>M</option><option value="16px"'+(vs.borderRadius==='16px'?' selected':'')+'>Lg</option><option value="9999px"'+(vs.borderRadius==='9999px'?' selected':'')+'>Pill</option></select></div>';
  t2+='<div class="ft-row"><label>Border</label><select class="ft-select" onchange="setViewStyle('+si+',\'border\',this.value||undefined)"><option value="">None</option><option value="1px solid #e0e0e0"'+(vs.border&&vs.border.includes('#e0e0e0')?' selected':'')+'>Light</option><option value="1px solid #999"'+(vs.border&&vs.border.includes('#999')?' selected':'')+'>Med</option><option value="2px solid var(--box-accent)"'+(vs.border&&vs.border.includes('accent')?' selected':'')+'>Accent</option></select>';
  t2+='<label>Text</label><input type="color" class="ft-color" value="'+(vs.color||'#000000')+'" onchange="setViewStyle('+si+',\'color\',this.value)" title="Text color override"></div>';

  // Grid position (compact)
  t2+='<div class="ft-row"><label>Grid</label>Col <input class="ft-input" type="number" min="1" max="'+COLS+'" value="'+(n.col||1)+'" onchange="setProp('+si+',\'col\',+this.value)" style="width:40px"> Span <input class="ft-input" type="number" min="1" max="'+COLS+'" value="'+(n.colSpan||1)+'" onchange="setProp('+si+',\'colSpan\',+this.value)" style="width:40px"> Row <input class="ft-input" type="number" min="1" value="'+(n.row||1)+'" onchange="setProp('+si+',\'row\',+this.value)" style="width:40px"> H <input class="ft-input" type="number" min="1" value="'+(n.rowSpan||1)+'" onchange="setProp('+si+',\'rowSpan\',+this.value)" style="width:40px"></div>';

  t2+='</div>';

  ft.innerHTML=t1+t2;
  ft.classList.add('active');

  // Position toolbar
  ft.style.position='fixed';
  let ftTop=rect.top-44;
  if(ftTop<60)ftTop=rect.bottom+4;
  let ftLeft=rect.left;
  const ftWidth=ft.offsetWidth||320;
  if(ftLeft+ftWidth>window.innerWidth-8)ftLeft=window.innerWidth-ftWidth-8;
  if(ftLeft<8)ftLeft=8;
  if(ftTop<8)ftTop=8;
  ft.style.top=ftTop+'px';
  ft.style.left=ftLeft+'px';
}

function hideToolbar(){
  document.getElementById('floating-toolbar').classList.remove('active');
}

// === Add Picker ===
function showAddPicker(x,y){
  const ap=document.getElementById('add-picker');
  const wrap=document.getElementById('canvas-wrap').getBoundingClientRect();
  // Picker is grouped by category so users see related Views together.
  // Mirrors how the Actor picker is already separated from the View picker.
  const categories=[
    {label:'Content',items:[
      {type:'feed', icon:'&#128240;',label:'Feed'},
      {type:'posts',icon:'&#128196;',label:'Posts'},
      {type:'text', icon:'Aa',       label:'Text'},
      {type:'image',icon:'&#128247;',label:'Image'},
      {type:'music',icon:'&#127925;',label:'Music'},
    ]},
    {label:'Profile',items:[
      {type:'identity',icon:'&#128100;',label:'Identity'},
      {type:'banner',  icon:'&#127968;',label:'Banner'},
      {type:'link',    icon:'&#128279;',label:'Link'},
    ]},
    {label:'Interactive',items:[
      {type:'actor',icon:'&#9881;',  label:'Actor'},
    ]},
  ];
  ap.innerHTML=categories.map(cat=>
    '<div class="ap-group-label">'+cat.label+'</div>'+
    '<div class="ap-group">'+cat.items.map(t=>
      '<div class="ap-card" data-add-type="'+t.type+'"><div class="ap-icon">'+t.icon+'</div><div class="ap-label">'+t.label+'</div></div>'
    ).join('')+'</div>'
  ).join('');
  ap.classList.add('active');
  ap.style.position='fixed';
  let apLeft=x-120;
  let apTop=y-80;
  if(apLeft<8)apLeft=8;
  if(apLeft+260>window.innerWidth)apLeft=window.innerWidth-268;
  if(apTop<60)apTop=60;
  if(apTop+200>window.innerHeight)apTop=window.innerHeight-208;
  ap.style.left=apLeft+'px';
  ap.style.top=apTop+'px';
  ap._gridX=x;ap._gridY=y;

  ap.querySelectorAll('.ap-card').forEach(card=>{
    card.addEventListener('click',function(){
      const type=card.dataset.addType;
      if(type==='actor'){
        closeAddPicker();
        showActorSearch(ap._gridX,ap._gridY);
      }else{
        addViewAt(type,ap._gridX,ap._gridY);
        closeAddPicker();
      }
    });
  });
}
function closeAddPicker(){document.getElementById('add-picker').classList.remove('active')}

// === Actor Search (Fuzzy Finder) ===
const _installedActors=(function(){
  try{const el=document.getElementById('dsl-actors');return el?JSON.parse(el.textContent):[];}catch(e){return[];}
})();
let _actorSearchGridX=0,_actorSearchGridY=0,_actorSearchIdx=0;

function showActorSearch(gridX,gridY){
  _actorSearchGridX=gridX;_actorSearchGridY=gridY;_actorSearchIdx=0;
  const as=document.getElementById('actor-search');
  const input=document.getElementById('actor-search-input');
  // Position near center of viewport
  as.style.left=Math.max(20,Math.min(window.innerWidth-340,(gridX||window.innerWidth/2)-160))+'px';
  as.style.top=Math.max(60,Math.min(window.innerHeight-420,(gridY||300)-50))+'px';
  as.style.position='fixed';
  as.classList.add('active');
  input.value='';
  renderActorList('');
  setTimeout(()=>input.focus(),50);
}
function closeActorSearch(){document.getElementById('actor-search').classList.remove('active')}

function renderActorList(query){
  const list=document.getElementById('actor-search-list');
  const q=query.toLowerCase();
  // Filter: already-placed actors dimmed
  const placed=new Set(state.spec.layout.filter(n=>n.type==='actor'&&n.actorId).map(n=>n.actorId));
  const matches=_installedActors.filter(a=>{
    if(!q)return true;
    const haystack=(a.id+' '+a.name+' '+(a.description||'')+' '+(a.tags||[]).join(' ')).toLowerCase();
    return haystack.includes(q);
  });
  if(matches.length===0){
    list.innerHTML='<div class="as-empty">No actors found</div>';
    return;
  }
  _actorSearchIdx=Math.min(_actorSearchIdx,matches.length-1);
  list.innerHTML=matches.map((a,i)=>{
    const isPlaced=placed.has(a.id);
    const sel=i===_actorSearchIdx?' selected':'';
    const dim=isPlaced?' style="opacity:0.5"':'';
    const tags=(a.tags||[]).map(t=>'<span class="as-tag">'+t+'</span>').join('');
    const classBadge='<span class="as-tag class-tag">'+a.class+'</span>';
    const skillCount=(a.skills||[]).length;
    const skillLabel=skillCount?'<span class="as-tag">'+skillCount+' skill'+(skillCount>1?'s':'')+'</span>':'';
    return '<div class="as-item'+sel+'" data-actor-id="'+a.id+'"'+dim+'>'+
      '<div class="as-item-name">'+a.name+(isPlaced?' &#10003;':'')+'</div>'+
      '<div class="as-item-desc">'+(a.description||'')+'</div>'+
      '<div class="as-item-meta">'+classBadge+tags+skillLabel+'</div>'+
    '</div>';
  }).join('');
  list.querySelectorAll('.as-item').forEach(item=>{
    item.addEventListener('click',()=>selectActor(item.dataset.actorId));
  });
}

function selectActor(actorId){
  closeActorSearch();
  snapshot();
  const wrap=document.getElementById('canvas-wrap').getBoundingClientRect();
  const colS=colStride(),rowS=rowStride();
  let col=Math.max(1,Math.min(COLS,Math.floor((_actorSearchGridX-wrap.left)/colS)+1));
  let row=Math.max(1,Math.floor((_actorSearchGridY-wrap.top)/rowS)+1);
  const node={type:'actor',class:'actor',col:col,colSpan:Math.min(COLS-col+1,6),row:row,rowSpan:1,visible:true,actorId:actorId,actorConfig:{}};
  state.spec.layout.push(node);
  state.selected=state.spec.layout.length-1;
  renderCanvas();showToolbar();
}

// Actor search keyboard navigation
document.getElementById('actor-search-input').addEventListener('input',function(e){
  _actorSearchIdx=0;
  renderActorList(e.target.value);
});
document.getElementById('actor-search-input').addEventListener('keydown',function(e){
  const list=document.getElementById('actor-search-list');
  const items=list.querySelectorAll('.as-item');
  if(e.key==='ArrowDown'){e.preventDefault();_actorSearchIdx=Math.min(_actorSearchIdx+1,items.length-1);renderActorList(e.target.value);}
  else if(e.key==='ArrowUp'){e.preventDefault();_actorSearchIdx=Math.max(_actorSearchIdx-1,0);renderActorList(e.target.value);}
  else if(e.key==='Enter'){e.preventDefault();const sel=items[_actorSearchIdx];if(sel)selectActor(sel.dataset.actorId);}
  else if(e.key==='Escape'){closeActorSearch();}
});
// Close on outside click
document.addEventListener('click',function(e){
  if(!e.target.closest('#actor-search')&&!e.target.closest('.ap-card')){closeActorSearch();}
},{capture:true});

window.showAddPickerCenter=function(){
  const wrap=document.getElementById('canvas-wrap').getBoundingClientRect();
  showAddPicker(wrap.left+wrap.width/2,wrap.top+200);
};

// Close add picker when clicking outside
document.addEventListener('click',function(e){
  if(!e.target.closest('#add-picker')&&!e.target.closest('[onclick*=showAddPicker]')){
    closeAddPicker();
  }
},{capture:true});

// Natural size per View type on drop. colSpan snaps to available width;
// rowSpan is the authored default. Users resize from there.
const VIEW_DEFAULTS={
  text:    {colSpan:12, rowSpan:1},
  image:   {colSpan:6,  rowSpan:2},
  posts:   {colSpan:12, rowSpan:4},
  link:    {colSpan:6,  rowSpan:1},
  music:   {colSpan:12, rowSpan:1},
  actor:   {colSpan:6,  rowSpan:1},
  banner:  {colSpan:12, rowSpan:2},
  identity:{colSpan:12, rowSpan:5},
  feed:    {colSpan:12, rowSpan:5},
};
function addViewAt(type,x,y){
  const wrap=document.getElementById('canvas-wrap').getBoundingClientRect();
  const colS=colStride(),rowS=rowStride();
  let col=Math.max(1,Math.min(COLS,Math.floor((x-wrap.left)/colS)+1));
  let row=Math.max(1,Math.floor((y-wrap.top)/rowS)+1);
  snapshot();
  const d=VIEW_DEFAULTS[type]||{colSpan:6,rowSpan:1};
  const colSpan=Math.min(COLS-col+1,d.colSpan);
  const node={type:type,class:'view',col:col,colSpan:colSpan,row:row,rowSpan:d.rowSpan,visible:true};
  if(type==='image')node.src='';
  if(type==='text')node.content='';
  if(type==='link'){node.url='';node.label='';node.imageUrl='';}
  if(type==='music'){node.class='micro-actor';node.title='';node.artist='';node.src='';node.artUrl='';}
  if(type==='actor'){node.class='actor';node.actorId='';node.actorConfig={};}
  state.spec.layout.push(node);
  state.selected=state.spec.layout.length-1;
  renderCanvas();showToolbar();
}

// === Property Setters ===
window.setViewStyle=function(i,key,val){
  snapshot();
  if(!state.spec.layout[i].style)state.spec.layout[i].style={};
  if(val===undefined||val==='')delete state.spec.layout[i].style[key];
  else state.spec.layout[i].style[key]=val;
  renderCanvas();showToolbar();
};
window.setProp=function(i,key,val){
  snapshot();
  state.spec.layout[i][key]=val;
  updateView(i);
};
window.toggleProp=function(i,key,val){
  snapshot();
  state.spec.layout[i][key]=state.spec.layout[i][key]===val?undefined:val;
  updateView(i);showToolbar();
};
window.removeView=function(i){
  snapshot();
  state.spec.layout.splice(i,1);
  state.selected=-1;
  renderCanvas();hideToolbar();
};
window.uploadFile=async function(i,key,file){
  if(!file)return;
  const st=document.getElementById('status');
  st.textContent='Uploading '+file.name+'...';st.style.color='#666';
  const form=new FormData();form.append('file',file);
  try{
    const r=await fetch('/upload/'+USERNAME,{method:'POST',body:form});
    const data=await r.json();
    if(data.ok){
      snapshot();
      if(i===-1&&key==='_bgImage'){state.spec.theme.backgroundImage=data.path;updateTheme();renderThemeUI();}
      else if(i>=0){state.spec.layout[i][key]=data.path;updateView(i);showToolbar();}
      st.textContent='Uploaded: '+data.path;st.style.color='#16a34a';
    }else{st.textContent='Upload failed: '+data.error;st.style.color='#dc2626';}
  }catch(e){st.textContent='Upload error: '+e.message;st.style.color='#dc2626';}
};

// === Drag & Resize ===
document.addEventListener('mousemove',function(e){
  const colS=colStride(),rowS=rowStride();
  if(state.dragState){
    const d=state.dragState;const n=state.spec.layout[d.index];
    let nc=d.origCol+Math.round((e.clientX-d.startX)/colS);
    let nr=d.origRow+Math.round((e.clientY-d.startY)/rowS);
    nc=Math.max(1,Math.min(COLS-(n.colSpan||1)+1,nc));
    nr=Math.max(1,nr);
    if(!isOccupied(nc,nr,n.colSpan||1,n.rowSpan||1,d.index)){
      n.col=nc;n.row=nr;renderCanvas();showToolbar();
    }
  }
  if(state.resizeState){
    const d=state.resizeState;const n=state.spec.layout[d.index];
    const dx=Math.round((e.clientX-d.startX)/colS);
    const dy=Math.round((e.clientY-d.startY)/rowS);
    let nc=d.origCol,nr=d.origRow,ncs=d.origCS,nrs=d.origRS;
    if(d.corner==='br'){ncs=d.origCS+dx;nrs=d.origRS+dy;}
    else if(d.corner==='bl'){nc=d.origCol+dx;ncs=d.origCS-dx;nrs=d.origRS+dy;}
    else if(d.corner==='tr'){ncs=d.origCS+dx;nr=d.origRow+dy;nrs=d.origRS-dy;}
    else if(d.corner==='tl'){nc=d.origCol+dx;ncs=d.origCS-dx;nr=d.origRow+dy;nrs=d.origRS-dy;}
    nc=Math.max(1,nc);nr=Math.max(1,nr);
    ncs=Math.max(1,Math.min(COLS-nc+1,ncs));nrs=Math.max(1,nrs);
    if(!isOccupied(nc,nr,ncs,nrs,d.index)){
      n.col=nc;n.row=nr;n.colSpan=ncs;n.rowSpan=nrs;renderCanvas();showToolbar();
    }
  }
});
document.addEventListener('mouseup',function(){
  if(state.dragState||state.resizeState){
    state.dragState=null;state.resizeState=null;
    document.querySelectorAll('.dragging').forEach(el=>el.classList.remove('dragging'));
    renderCanvas();
  }
});

// === Canvas Click (deselect + add picker) ===
document.getElementById('canvas').addEventListener('click',function(e){
  if(e.target.closest('.view-block'))return;
  // Deselect if something is selected
  if(state.selected>=0){state.selected=-1;renderCanvas();hideToolbar();}
  // Always show add picker on empty canvas click
  closeAddPicker();
  showAddPicker(e.clientX,e.clientY);
});

// === Double-click for inline text editing ===
document.getElementById('canvas').addEventListener('dblclick',function(e){
  const block=e.target.closest('.view-block');
  if(!block)return;
  const i=+block.dataset.index;
  const n=state.spec.layout[i];
  if(n.type!=='text')return;
  const textEl=block.querySelector('[data-view-text]');
  if(!textEl)return;
  state.editing=true;
  textEl.contentEditable='true';
  textEl.style.pointerEvents='auto';
  textEl.focus();
  // Select all text
  const range=document.createRange();range.selectNodeContents(textEl);
  const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);

  function finish(){
    snapshot();
    n.content=textEl.textContent;
    textEl.contentEditable='false';
    state.editing=false;
    updateView(i);
  }
  textEl.addEventListener('blur',finish,{once:true});
  textEl.addEventListener('keydown',function(ke){
    if(ke.key==='Escape'||ke.key==='Enter'){ke.preventDefault();textEl.blur();}
  });
});

// === Keyboard Shortcuts ===
document.addEventListener('keydown',function(e){
  if(state.editing)return;
  if((e.key==='Delete'||e.key==='Backspace')&&state.selected>=0){
    e.preventDefault();snapshot();
    state.spec.layout.splice(state.selected,1);
    state.selected=-1;renderCanvas();hideToolbar();
  }
  if(e.key==='Escape'){state.selected=-1;renderCanvas();hideToolbar();closeAddPicker();
    if(state.themeOpen){state.themeOpen=false;document.getElementById('theme-panel').classList.remove('open');}
  }
  if(e.ctrlKey&&e.key==='z'){e.preventDefault();if(e.shiftKey)redo();else undo();}
});

// === Save ===
window.save=async function(){
  const st=document.getElementById('status');
  st.textContent='Compiling...';st.style.color='#666';
  try{
    const r=await fetch('/@'+USERNAME+'/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(state.spec)});
    // Server may respond JSON (new) or plain text (legacy). Try JSON first.
    let data=null,raw='';
    try{data=await r.clone().json();}catch{raw=await r.text();}
    if(r.ok){
      // Success: status 200 with either {ok:true} or plain "ok".
      const warn=data&&data.warning;
      st.textContent=warn?('Saved (local only): '+warn):'Saved!';
      st.style.color=warn?'#f59e0b':'#16a34a';
      setTimeout(()=>window.location='/@'+USERNAME,warn?2000:500);
    } else {
      const msg=(data&&data.error)||raw||('HTTP '+r.status);
      st.textContent='Error: '+msg;st.style.color='#dc2626';
    }
  }catch(e){st.textContent='Error: '+e.message;st.style.color='#dc2626';}
};

// === Window Resize ===
window.addEventListener('resize',()=>renderCanvas());

// === Init ===
renderCanvas();
})();
"##);
    html.push_str("</script>");
    html
}
