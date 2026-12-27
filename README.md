# Tide Mini App SDK

**English** | [简体中文](README.zh-CN.md)

Let an AI agent build mini apps for the [Tide browser](https://tide.1team.top) on iPhone and iPad. You say what you want; the agent writes and tests it on your computer, then puts it on your phone.

## Start

Give this to an AI coding agent that can run commands (Claude Code, Codex, Cursor and others), with your own idea in the brackets:

```text
Read https://github.com/jae-jae/tide-miniapp-sdk, clone it, and follow its AGENTS.md to build a Tide mini app for me:
[what it should do, and the address of any website it uses]
Test it in the simulator, then pack it into a .tideapp file.
```

Your computer needs [Node.js](https://nodejs.org) 22 or later and Chrome, Chromium or Edge. Nothing else has to be installed. Without Git, [download the zip](https://github.com/jae-jae/tide-miniapp-sdk/releases/latest/download/tide-miniapp-sdk.zip), unpack it and give the folder to the agent.

## Put it on your phone

- **As a file**: send the `.tideapp` file to your device, then open **More → Mini Apps → Import from Files** in Tide.
- **Directly**: turn on **More → Mini Apps → Dev Mode** in Tide, tap **Copy for AI** and give the text to the agent. It can then install every change by itself, and read the log and the screen.

## Discover and share

Browse community-shared mini apps on GitHub under the [`tide-miniapp`](https://github.com/topics/tide-miniapp) topic. If you publish your own mini app or subscription publicly on GitHub, add the `tide-miniapp` topic to your repository and include the `apps.json` subscription link or `.tideapp` download link in the README so other Tide users can find and install it.

## What is inside

| Path | Contents |
|---|---|
| [docs/GUIDE.md](docs/GUIDE.md) | For users: ask for a mini app, install, update and repair it |
| [AGENTS.md](AGENTS.md), [docs/AGENTS.md](docs/AGENTS.md) | For agents: how to build one |
| [SPEC.md](SPEC.md) | The exact contract between a mini app and Tide |
| [template/](template) | The starting point of a new mini app |
| [examples/](examples) | Two complete mini apps |
| [sdk/](sdk) | Simulator, checker, packager and push tool; see [sdk/README.md](sdk/README.md) |

## License

[MIT](LICENSE)
