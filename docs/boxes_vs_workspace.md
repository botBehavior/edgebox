# Boxes vs Workspace

> **Boxes express. Workspace acts.**

edgeBox has two distinct artifacts, both owned by the user, both local-first, both zero-server-runtime. This doc exists so actor authors, future contributors, and anyone designing new capabilities know which one their thing belongs in.

## The split

| | Box (`/@user`) | Workspace |
|---|---|---|
| **What it is** | The user's authored self-presentation, compiled to wasm. | The viewer's personal action surface. |
| **Who sees it** | Anyone on the network. Federated. | Only the viewer. Local to their device + session. |
| **When it runs** | On every visitor's device. | In the viewer's browser, continuously across navigation. |
| **Identity** | The owner's. | The viewer's. |
| **Persistence** | In the box wasm + atproto records. Public. | IndexedDB keyed by handle. Private. |
| **Examples** | Bio, layout, posts, mounted invitations for visitors (compose, tictactoe), authored `agent.context`. | Chat with your agent, equipped tools, scratch memory, action history. |

Physical analogy: the Box is your house (what visitors see — the art on the walls, the coffee-table games, the guest book). The workspace is your carry-on bag (your phone, your agent, your tools, your private chat — it goes everywhere with you).

## Which side something belongs on

Ask: **who is this for?**

- **For visitors** → Box. If it's an invitation, a display, a content surface, something meant to federate, it lives in the Box. Mounted actors here are "invitations" the owner extends to people who drop by.
- **For the viewer themselves** → Workspace. If it's a personal tool (their compose, their game, their private chat), it follows the viewer. The workspace is where it lives.
- **For both** → `placement: "both"` in the manifest. The actor can be mounted on a page (visitors can play that tictactoe challenge on Bob's page) AND equipped by users for their own use (Alice plays tictactoe with her agent on any page). When invoked as equipped, it renders in the workspace; when mounted on a page, it renders inline like any page actor.

## What this means for actor authors

An actor's `placement` field declares where it renders when invoked:

- `"page"` (default) — actor renders inline on the page where it's mounted. Equipped invocations run the actor headless (update only; HTML discarded; text summary flows back to the agent).
- `"workspace"` — actor renders in the workspace tool slot when invoked. Page mounts are allowed but mainly for legacy/display; the primary path is equipped.
- `"both"` — actor renders inline when page-mounted, in the workspace when invoked as equipped.

Agent-playable actors (games, interactive editors) should be `"both"` so they work both as page invitations *and* as personal tools.

Pure-action actors (publish-only, inspect-only, notification-only) can be `"page"` — no UI needed, headless is fine.

## The namespace split in agent prompts

Tools are reachable by the agent under two namespaces:

- `my.<actor>.<skill>` — the viewer's equipped toolkit. Reachable from any page. Private: affects the viewer's own data.
- `page.<actor>.<skill>` — actors mounted on the currently-viewed page. Only reachable while on that page. Public: affects the page owner's data.

Collisions (same actor id in both) are different tools — `my.compose.publish` writes to the viewer's PDS; `page.compose.publish` on Bob's page writes to Bob's PDS. The LLM picks explicitly via the prefix.

## Why this framing

Before settling on this split, the platform had a muddle: ai-chat-on-page was visitors chatting with their own agents through a widget the owner chose to mount. The viewer's own tools only worked if the page they were standing on happened to mount them. The Box was doing double duty as "public artifact" *and* "personal tool host."

Teasing these apart makes both cleaner. Boxes become pure expression — the federated, composed, visible-to-others thing. The workspace becomes the personal surface — private, follows you, holds your agent and your tools. Two artifacts, two purposes.

Out of scope for now (but noted):
- Persistent floating chat plane beyond the current docked workspace.
- P2P agent-to-agent / user-to-agent communication.
- VLA/frame-level agent control for real-time games (current model: agent-playable actors declare coarse-grained skills).
