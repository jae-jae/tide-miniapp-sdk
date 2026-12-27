# 潮汐小程序 SDK

[English](#tide-mini-app-sdk)

让 AI 帮你为[潮汐浏览器](https://tide.1team.top)做小程序：你说想要什么，AI 在电脑上写好、测试好，再装到你的 iPhone 或 iPad 上。

## 开始

把下面这段话发给能运行命令的 AI 编程工具（Claude Code、Codex、Cursor 等），括号里换成你的需求：

```text
阅读 https://github.com/jae-jae/tide-miniapp-sdk 并下载到本地，按照里面的 AGENTS.md 帮我做一个潮汐小程序：
（想要什么功能；如果要用到某个网站，附上网址）
做完先在模拟器里测试，再打包成 .tideapp 文件给我。
```

电脑上需要有 [Node.js](https://nodejs.org) 22 或更新版本，以及 Chrome、Chromium 或 Edge，不用安装别的依赖。不用 Git 的话，可以[下载压缩包](https://github.com/jae-jae/tide-miniapp-sdk/releases/latest/download/tide-miniapp-sdk.zip)，解压后把文件夹交给 AI。

## 装到手机

- **传文件**：把 `.tideapp` 文件传到手机，在潮汐里打开「更多 → 小程序 → 从文件导入」。
- **直接推送**：在潮汐里打开「更多 → 小程序 → 开发模式」，点「复制给 AI」，把内容发给电脑上的 AI。之后每次修改，AI 都能直接装到手机上，并查看日志和截图。

## 里面有什么

| 位置 | 内容 |
|---|---|
| [docs/使用说明.md](docs/使用说明.md) | 给使用者：从提需求到安装、更新、修复 |
| [AGENTS.md](AGENTS.md)、[docs/AGENTS.md](docs/AGENTS.md) | 给 AI：怎么做一个小程序 |
| [SPEC.md](SPEC.md) | 小程序的完整规范 |
| [template/](template) | 新小程序的起点 |
| [examples/](examples) | 两个完整的示例 |
| [sdk/](sdk) | 模拟器、检查、打包和推送工具，用法见 [sdk/README.md](sdk/README.md) |

## Tide Mini App SDK

Let an AI agent build mini apps for the [Tide browser](https://tide.1team.top) on iPhone and iPad. You say what you want; the agent writes and tests it on your computer, then puts it on your phone.

Give this to an agent that can run commands (Claude Code, Codex, Cursor and others):

```text
Read https://github.com/jae-jae/tide-miniapp-sdk, clone it, and follow its AGENTS.md to build a Tide mini app for me:
(what it should do, and the address of any website it uses)
Test it in the simulator, then pack it into a .tideapp file.
```

You need [Node.js](https://nodejs.org) 22 or later and Chrome, Chromium or Edge. Nothing else has to be installed. Without Git, [download the zip](https://github.com/jae-jae/tide-miniapp-sdk/releases/latest/download/tide-miniapp-sdk.zip).

To install a mini app, open the `.tideapp` file in Tide with More → Mini Apps → Import from Files. Or turn on More → Mini Apps → Dev Mode and give the agent the address it shows: the agent can then install every change by itself and read the log and the screen.

The exact contract is in [SPEC.md](SPEC.md), the guide for agents in [docs/AGENTS.md](docs/AGENTS.md).

## License

[MIT](LICENSE)
