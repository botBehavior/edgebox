/**
 * Platform navigation bar. Rendered server-side, injected into every page
 * except login/register. Not part of any Box.
 */

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export { escapeHtml };

export function renderNav(session) {
  const style = `style="display:flex;align-items:center;gap:1rem;padding:0.6rem 1.5rem;background:#1a1a1a;color:#fff;font-family:system-ui,sans-serif;font-size:0.9rem"`;
  const linkStyle = `style="color:#93c5fd;text-decoration:none"`;
  const btnStyle = `style="color:#93c5fd;background:none;border:none;cursor:pointer;font-size:0.9rem;padding:0;font-family:inherit"`;

  let links = `<a href="/marketplace" ${linkStyle}>Explore</a><a href="/feed" ${linkStyle}>Feed</a>`;

  if (session) {
    const u = escapeHtml(session.username);
    links = `<a href="/@${u}" ${linkStyle}>My Box</a>` +
      `<a href="/@${u}/edit" ${linkStyle}>Edit</a>` +
      links +
      `<span style="flex:1"></span>` +
      `<span style="color:#aaa">@${u}</span>` +
      `<form method="POST" action="/auth/logout" style="margin:0;display:inline">` +
      `<button type="submit" ${btnStyle}>Logout</button></form>`;
  } else {
    links += `<span style="flex:1"></span>` +
      `<a href="/login" ${linkStyle}>Log in</a>`;
  }

  return `<nav id="linkbox-nav" ${style}><a href="/" style="color:#fff;text-decoration:none;font-weight:600">linkBox</a>${links}</nav>`;
}
