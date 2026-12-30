# BearChat

A minimal chat interface for OpenAI-compatible inference servers such as vLLM, [llmhop](https://github.com/mirkolenz/llmhop), or OpenRouter.
It runs entirely in the browser, so any static file server can host it.

## Features

- Streaming responses with reasoning, Markdown, code highlighting, math, and Mermaid diagrams.
- Attachments of images, documents and text files, dictation and read aloud.
  Images are downscaled to JPEG, and documents such as PDF, Word, PowerPoint, Excel, OpenDocument, RTF and EPUB are converted to Markdown in the browser with [anydoc](https://github.com/firecrawl/anydoc), while other binary files are rejected.
- Editing, retrying, continuing, forking and deleting messages.
- Messages sent during a reply or a summary are queued and sent after it, unless they are removed or sent right away, which ends the reply and its agents after their current step, so their work is kept.
  A reply that waits for the answers to its questions stops right away instead.
  Stopping a reply or a failure pauses the queue until the next message is sent.
- Per-chat model, reasoning effort and tool execution mode, plus custom instructions and request options.
- Tools that run in the browser: a Python sandbox, private files in folders with line ranges, exact edits, moves and image viewing, and search in the saved chats, plus MCP servers chosen by the user or operator.
  The files are managed in a tree in the sidebar, with drag and drop also by keyboard, renaming, a context menu, type-ahead search, expanding and collapsing all folders, and multiple selection with Ctrl and Shift or a select mode for touch screens, for downloading, deleting or moving many files at once.
  Uploads of files, folders and zip archives keep their folder structure, where a zip archive becomes a folder named after it, and are converted like attachments.
  They skip the clutter of operating systems and version control, such as `.DS_Store`, `Thumbs.db` and `.git`.
  Uploaded folders merge into existing ones, and files whose names are taken are numbered, such as `report-2.md`.
  The files are available to Python through `open()`, `pathlib`, `os` and imports, which behave as in CPython except for the file metadata of `os.stat()`, and packages need an `__init__.py`.
  Each Python run starts from a fresh interpreter.
  Attachments belong to a single chat, while files persist across chats.
  The model reads at most a tenth of the context window of each tool result, its start and end with a note on what was cut, while the chat keeps the whole result.
- The system prompt and the tool definitions only change with the settings, the skills and the MCP servers, while user messages start with the time they were sent, so servers reuse the cached prompt prefix across the replies, summaries and agents of a chat.
- MCP servers over Streamable HTTP, both the stateless protocol revision 2026-07-28 and earlier ones: tools, server instructions, resources and resource templates attached from the paperclip and converted like attachments, prompts inserted with `/`, completions for their arguments, forms when a server asks for input, and a header with a key for servers that need one.
- [Agent Skills](https://agentskills.io) from folders such as `skills/pdf` with a `SKILL.md` in the files, named after their folder.
  Like the instructions of MCP servers, the system prompt lists the skills with the descriptions from their frontmatter, and the model reads a skill's files with the file tools when a task matches it.
  Users ask for a skill with `/`, which inserts a request to use it into the message.
- Agents like the subagents of Claude Code: the model delegates tasks to agents that start from its prompt alone, with its tools, settings and system prompt, and only their final answer returns to it.
  The model can choose an agent's reasoning effort among the levels that the model accepts.
  Several agents run at once when the model calls the tool several times in one step, and stopping the reply stops them.
  An agent's reply streams into its tool call, where it is shown and stored with the chat.
  Agents cannot start agents, and MCP tools that need approval are denied for them.
- A todo list like in Claude Code, which the model writes for tasks with several steps, shown in its tool calls and pinned above the message field while the chat is busy and the list has unfinished items.
- Questions of the model to the user, asked one at a time in the chat with options to choose one or several, another answer, skipping optional questions, and progress.
  The tool waits for the answers like any running tool, so stopping the reply declines them.
- Token usage, generation speed and context usage per reply.
- Compaction like in Claude Code: once a reply fills 90% of the context window, which the server reports as `max_model_len` or `context_length`, the model summarizes the conversation into a checkpoint, and requests send only the checkpoint and the messages after it.
  A reply that fills the context while it uses tools stops between two steps and continues from the summary, up to three times per message of the user, unless queued messages follow.
  The summary can also be requested manually, and deleting it sends the earlier messages again.
- Chats are stored in IndexedDB, and can be searched, exported and imported.
  Messages reference binary content such as attachments and images in tool results, which is stored once per content and only sent to the model as part of a request.
  Exports embed their attachments and follow `backup.schema.json`, and temporary chats are never stored.
  Stored settings and message details that a version no longer knows are ignored, while importing a backup with such values fails.
  Messages that a version cannot read keep their place in the chat and stay stored unchanged, but are neither sent nor exported.
  A chat that cannot be saved, such as when the storage is full, stays in memory until a later save succeeds, and leaving the page asks for confirmation.
- Exporting, importing and resetting the data in the browser need no server, so they are available in the settings, on the sign-in screen, and when the app fails to start.
  Resetting deletes all chats, files and settings and signs out.
- Installable as an app on desktop and mobile, with icons rendered from the favicon during the build.

## Development

```sh
nix develop  # installs the npm dependencies
npm run dev
```

With `BEARCHAT_PROXY=http://localhost:8080 npm run dev`, the dev server proxies `/v1` to that server and serves a matching `config.json`, so the app talks to it on the same origin without cross-origin requests.

## Configuration

The operator configures a deployment through an optional `config.json` next to `index.html`.
All options are optional, and unknown keys are rejected.
Each build ships `config.schema.json`, so editors validate the file when it starts with `"$schema": "./config.schema.json"`.

| Option            | Default      | Description                                                                              |
| ----------------- | ------------ | ---------------------------------------------------------------------------------------- |
| `title`           | `"BearChat"` | Name shown in the interface.                                                             |
| `baseURL`         | unset        | Inference endpoint such as `"/v1"`. Users enter one themselves if unset.                 |
| `auth`            | `"token"`    | `"token"` keeps the token in `sessionStorage`, `"cookie"` delegates it to the proxy.     |
| `models`          | unset        | Allowlist of model ids to show, in this order. All listed models are shown if unset.     |
| `reasoningLevels` | `{}`         | Allowlists of reasoning levels by model id, in this order. Models without one allow all. |
| `defaults`        | `{}`         | Settings that users start from and can change, see below.                                |
| `locked`          | `{}`         | Settings fixed to these values, whose controls are hidden.                               |

Chat templates may reject reasoning levels they do not know, such as Qwen3.8, which accepts `{"qwen3.8-27b": ["provider-default", "low", "medium", "xhigh"]}`.
A level the chat's model does not accept falls back to the default, or to the first level of the model, while a locked level must be accepted by every model with an allowlist.

If `baseURL` points to a server that needs no token, the app skips the sign-in and hides the sign-out button.
The build uses relative paths, so it can be served under any path such as `/chat/` without rebuilding.

### Settings

Settings are resolved from these layers, later ones take precedence:

1. **Defaults**, the built-in values below overridden by `defaults` in `config.json`.
2. **User** values changed in this browser, stored in `localStorage`.
3. **Chat** values stored with each chat, for the model, reasoning effort and tool execution mode.
4. **Locked** values from `locked` in `config.json`, which prevent accidental changes.
   A locked model that the server does not serve stops the sign-in instead of being ignored.

| Setting        | Built-in             | Description                                                                                  |
| -------------- | -------------------- | -------------------------------------------------------------------------------------------- |
| `model`        | first listed model   | Model of new chats.                                                                          |
| `reasoning`    | `"provider-default"` | Reasoning effort: `provider-default`, `none`, `minimal`, `low` to `high`, `xhigh`, `max`.    |
| `mode`         | `"ask"`              | MCP tools with side effects: `allow`, `ask` for approval, `deny`. Built-in tools always run. |
| `instructions` | `""`                 | Custom instructions added to the system prompt.                                              |
| `requestBody`  | `{}`                 | JSON merged into every request, e.g. `{"top_k": 20}`.                                        |
| `pythonTool`   | `true`               | Python sandbox, running [Monty](https://github.com/pydantic/monty) in the browser.           |
| `fileTools`    | `true`               | Text and image files in folders in the browser's private storage, managed in the sidebar.    |
| `chatTools`    | `true`               | Searching and reading the other saved chats.                                                 |
| `skillTools`   | `true`               | Agent Skills from `skills/<name>/SKILL.md` in the files, which need `fileTools`.             |
| `agentTools`   | `true`               | Agents that work on tasks in a conversation of their own, shown in their tool calls.         |
| `mcpServers`   | `{}`                 | MCP servers by name, e.g. `{"docs": {"url": "https://example.org/mcp"}}`, see below.         |

MCP servers must allow cross-origin requests, also with the header that carries a key, and are added by their exact URL, since redirects are rejected.
Servers of revisions before 2026-07-28 that use sessions must also expose the `Mcp-Session-Id` header.
If BearChat is served over HTTPS, browsers block servers over plain HTTP, except on localhost.
Chromium-based browsers also reach servers over HTTP on the local network once the user allows it.
The settings check the connection to a server once it is added, its URL or header changes, and again on request.
Servers that run locally over stdio need a bridge that serves them over HTTP.
Their names have up to 16 letters, digits or hyphens, and prefix the server's tools, such as `docs__search`.
Each server can be switched off with `"enabled": false`.

Servers that need authentication take a header with a key, such as `Authorization: Bearer …`, entered with the key button of the server in the settings.
Servers that only offer OAuth are not supported.

Tools need a server with tool calling, for example vLLM with `--enable-auto-tool-choice` and a `--tool-call-parser`.

## Nix

With `nix run github:mirkolenz/bearchat`, BearChat is served on <http://localhost:4173>, or on another address with `-- --listen localhost:8000`.

```nix
bearchat.packages.${system}.default.override {
  settings = {
    baseURL = "/v1";
    locked.instructions = "Answer in English.";
  };
}
```

The `settings` argument is written to `config.json`, so changing it does not rebuild the app.

## Deployment

The browser talks to the inference server directly, so the server either has to be on the same origin or allow cross-origin requests.
Without a `config.json`, BearChat runs on any static file server, for example `npm run build && npm run preview`, and users enter the server themselves, such as `https://openrouter.ai/api/v1`, which allows cross-origin requests.
Every release deploys such a demo to [GitHub Pages](https://mirkolenz.github.io/bearchat/).
The recommended setup serves BearChat and the inference server from the same origin behind Caddy.
There, Caddy stores the token in an `HttpOnly` cookie, so scripts never see it and it cannot be stolen through cross-site scripting.

The NixOS module sets this up, for example next to llmhop:

```nix
{
  imports = [ bearchat.nixosModules.default ];
  services.bearchat = {
    enable = true;
    virtualHost = "example.org";
    path = "/chat";
    redirectRoot = true;
    upstream = "unix/${config.services.llmhop.gateway.listen.default.socket}";
  };
}
```

Clients that send their own `Authorization` header, such as API scripts, are unaffected.
For other web servers, [`nix/module.nix`](nix/module.nix) shows the required routes.

## Security

- The build embeds a strict Content Security Policy that only allows scripts from the app itself.
  It permits WebAssembly for the Python sandbox, which has no access to the network or the page.
  It also blocks remote images, so model output cannot leak chat contents through image URLs.
  Links in replies only open after a confirmation that shows their URL, and links in diagrams are removed.
  A stricter policy set by the web server applies in addition, such as `connect-src 'self'` if no remote MCP servers are used.
- In token mode, the token is bound to the server it was entered for and is never written to IndexedDB or exports.
- Redirects of the inference server are rejected, so chats only reach the server that was entered.
- Since the login request carries the token in the `Authorization` header, browsers refuse to send it from other sites and Caddy redacts it in its logs.
- In cookie mode, every page of the same origin can use the session, so serve BearChat from a host without other apps.
  The NixOS module removes the cookie from requests to other services of the virtual host, so their backends do not receive the token.
  This does not cover services on other ports of the same hostname, since cookies ignore ports, or `forward_auth` in the virtual host, which Caddy runs earlier.
  The browser keeps the cookie for a week unless `sessionDuration` is changed, while the token itself stays valid until the inference server revokes it.
- `config.json` is for convenience, not access control, so access to models has to be enforced by the inference server.
  Anyone who can open the app can read it, so it must not contain secrets, such as MCP servers with a key in their URL.
- Imported chats never carry a tool execution mode, and their tool calls that wait for approval or were approved but not executed are denied, so a shared backup cannot approve tools on its own.
- MCP tools are prefixed with their server name, such as `docs__search`, so no tool can replace another or inherit its approval.
  Approvals are bound to the URL of the server and the definition of the tool they were requested for, and are denied if either changed meanwhile.
- MCP tools run without approval only if their server marks them as read-only, and only while their definitions are unchanged.
  The definitions a server lists first are pinned, and a tool that it adds or changes later, such as with new instructions in its description, asks for approval in every mode but `deny` until the changes are trusted in the settings.
- MCP servers can only ask for input while one of their tool calls, prompts or resource reads runs.
- Headers with the keys of MCP servers live in the tab's sessionStorage only, like the token in token mode, and are dropped once their server is removed, on sign-out and on reset.
  Keys in the URL of a server are kept in localStorage with the settings instead, but never reach exports.
  No browser storage keeps keys from scripts on the page, so the Content Security Policy is their protection.
- Dictation and read aloud only run on-device, so neither audio nor text leaves the browser.
