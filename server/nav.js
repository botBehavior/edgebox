/**
 * Platform navigation bar. Rendered server-side, injected into every page
 * except login/register. Not part of any Box.
 */

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export { escapeHtml };

export function renderNav(session, currentPath) {
  const path = currentPath || "";
  const isActive = (href) => path === href || (href !== "/" && path.startsWith(href)) ? ' class="active"' : '';

  let links = `<a href="/marketplace"${isActive("/marketplace")}>Explore</a>` +
    `<a href="/feed"${isActive("/feed")}>Feed</a>`;

  if (session) {
    const u = escapeHtml(session.handle);
    // Runtime agent status dot — driven by runner/app.js subscribing to
    // agent_client.onStatus. Starts gray ("off"); turns green on ready,
    // amber on loading/thinking, red on error. Click → /agent.
    const agentDot = `<a href="/agent" id="edgebox-agent-status" title="Agent status — click for detail" style="color:#9ca3af;text-decoration:none;font-size:0.9rem;padding:0 0.25rem" data-agent-phase="idle" data-model-status="off">&#x25CF;</a>`;
    links = `<a href="/@${u}"${isActive("/@" + u)}>My Box</a>` +
      `<a href="/@${u}/edit"${isActive("/@" + u + "/edit")}>Edit</a>` +
      links +
      `<span style="flex:1"></span>` +
      agentDot +
      `<span style="color:#aaa;font-size:0.85rem">@${u}</span>` +
      `<form method="POST" action="/auth/logout" style="margin:0;display:inline">` +
      `<button type="submit">Logout</button></form>`;
  } else {
    links += `<span style="flex:1"></span>` +
      `<a href="/login"${isActive("/login")}>Log in</a>`;
  }

  return `<nav id="edgebox-nav"><a href="/" class="lb-brand">linkBox</a>${links}</nav>`;
}
