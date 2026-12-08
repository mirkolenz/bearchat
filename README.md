# BearChat

A minimal chat interface for OpenAI-compatible inference servers such as vLLM, [llmhop](https://github.com/mirkolenz/llmhop), or OpenRouter.
It runs entirely in the browser, so any static file server can host it.

## Features

- Streaming responses with reasoning, Markdown, code highlighting, math, and Mermaid diagrams.
- Attachments of images, documents and text files, dictation and read aloud.
  Images are downscaled to JPEG, and documents such as PDF, Word, PowerPoint, Excel, OpenDocument, RTF and EPUB are converted to Markdown in the browser with [anydoc](https://github.com/firecrawl/anydoc), while other binary files are rejected.
- Editing, retrying, continuing, forking and deleting messages.
- Messages sent during a reply join it after its current step, and can also interrupt a model call that has not answered yet.
  They are listed with the queued messages until the reply receives them, and stay queued if the reply is stopped or ends first.
  Messages with attachments, and those that arrive after the reply ended or while it waits for approvals or a summary, are queued and sent after it, unless they are sent right away or removed.
  Stopping a reply or a failure pauses the queue until the next message is sent.
- Per-chat model, reasoning effort and tool execution mode, plus custom instructions and request options.
- Tools that run in the browser: a Python sandbox, private files in folders with line ranges, exact edits, moves and image viewing, and search in the saved chats, plus MCP servers chosen by the user or operator.
  The files are managed in a tree in the sidebar, with drag and drop, renaming, a context menu, type-ahead search and multiple selection.
  Uploads of files, folders and zip archives keep their folder structure, where a zip archive becomes a folder named after it, and are converted like attachments.
  Uploaded folders merge into existing ones, and files whose names are taken are numbered, such as `report-2.md`.
  The files are available to Python through `open()`, `pathlib`, `os` and imports, which behave as in CPython except for the file metadata of `os.stat()`, and packages need an `__init__.py`.
  Python keeps its variables across the runs of a chat and can also run a stored script.
  Attachments belong to a single chat, while files persist across chats.
  The model reads at most a tenth of the context window of each tool result, its start and end with a note on what was cut, while the chat keeps the whole result.
- User messages start with the time they were sent, which keeps the system prompt free of changing values, so servers can reuse the cached prompt prefix.
- MCP servers over the stateless protocol revision 2026-07-28: tools, server instructions, resources and resource templates attached from the paperclip and converted like attachments, prompts inserted with `/`, completions for their arguments, and forms when a server asks for input.
- [Agent Skills](https://agentskills.io) from folders such as `skills/pdf` with a `SKILL.md` in the files, named after their folder.
  The model loads a skill's instructions with a tool whose description lists the skills, and reads and runs the other files of its folder like any file.
  Users ask for a skill with `/`, which inserts a request to use it into the message.
  Summaries keep the instructions of the loaded skills, and the settings list the skills with the problems of their `SKILL.md`.
- Subagents like in Claude Code: the model delegates tasks to agents that start from its prompt alone, with its tools and settings, and only their final answer returns to it.
  An agent runs in the background by default, where its result arrives in a message that joins the running reply or starts a new one, or in the foreground, where the tool call waits for it and stopping the reply stops it.
  A running agent can be moved to the background, continued or steered by the model or the user, and stopped, and at most four agents run at once.
  Agents use the model and reasoning effort of their chat unless the model picks others among the served models and the levels they accept, and their final answer covers every message they received during their task.
  Each agent is a hidden chat of its own, which is shown live in a side panel with its reasoning and tool calls and is deleted, exported and imported with its chat.
  A chat stays open while its agents run or wait for the user, also when another chat is shown.
  Forks copy only the messages, so their agent calls keep their results, but the agents cannot be opened or continued there.
  An agent whose chat was changed in another tab stops instead of continuing in a copy.
- A todo list like in Claude Code, which the model writes for tasks with several steps, and which is pinned above the message field while it has unfinished items and the reply has not finished.
  Each agent has a list of its own.
- Questions of the model to the user, asked one at a time in the chat with options to choose one or several, another answer, skipping optional questions, and progress.
  The reply ends with the questions and continues with the answers, also after a reload.
  Agents ask in their side panel, and their line in the chat shows that they wait for input.
  A message sent or stopping the chat instead declines the questions.
- Token usage, generation speed and context usage per reply.
- Compaction like in Claude Code: once a reply fills 90% of the context window, which the server reports as `max_model_len` or `context_length`, the model summarizes the conversation into a checkpoint, and requests send only the checkpoint and the messages after it.
  A reply that fills the context while it uses tools stops between two steps and continues from the summary, up to three times per message.
  The summary can also be requested manually, and deleting it sends the earlier messages again.
  Messages sent during a summary are queued until it ends, also when they are sent right away.
- Chats are stored in IndexedDB, and can be searched, exported and imported.
  Messages reference binary content such as attachments and images in tool results, which is stored once per content and only sent to the model as part of a request.
  Exports embed their attachments and follow `backup.schema.json`, and temporary chats are never stored.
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
| `skillTools`   | `true`               | Agent Skills from `skills/<name>/SKILL.md` in the files.                                     |
| `agentTools`   | `true`               | Subagents that work on tasks in a chat of their own, in the foreground or background.        |
| `mcpServers`   | `{}`                 | MCP servers by name, e.g. `{"docs": {"url": "https://example.org/mcp"}}`, see below.         |

MCP servers must allow cross-origin requests and need no authentication.
Their names have up to 16 letters, digits or hyphens, and prefix the server's tools, such as `docs__search`.
Each server can be switched off with `"enabled": false`.

Tools need a server with tool calling, for example vLLM with `--enable-auto-tool-choice` and a `--tool-call-parser`.

## Nix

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
  A stricter policy set by the web server applies in addition, such as `connect-src 'self'` if no remote MCP servers are used.
- In token mode, the token is bound to the server it was entered for and is never written to IndexedDB or exports.
- Since the login request carries a custom header, browsers refuse to send it from other sites.
- In cookie mode, every page of the same origin can use the session, so serve BearChat from a host without other apps.
- `config.json` is for convenience, not access control, so access to models has to be enforced by the inference server.
- Imported chats never carry a tool execution mode, and their approved but unexecuted tool calls are denied, so a shared backup cannot approve tools on its own.
- MCP tools are prefixed with their server name, such as `docs__search`, so no tool can replace another or inherit its approval.
  Approvals are bound to the URL of the server that requested them and are denied if the server name refers to another URL meanwhile.
- Dictation only runs on-device, so audio never leaves the browser.
