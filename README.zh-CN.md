# 潮汐小程序 SDK

[English](README.md) | **简体中文**

让 AI 帮你为[潮汐浏览器](https://tide.1team.top)做小程序：你说想要什么，AI 在电脑上写好、测试好，再装到你的 iPhone 或 iPad 上。

## 开始

把下面这段话发给能运行命令的 AI 编程工具（Claude Code、Codex、Cursor 等），括号里换成你的需求：

```text
阅读 https://github.com/jae-jae/tide-miniapp-sdk 并下载到本地，按照里面的 AGENTS.md 帮我做一个潮汐小程序：
【想要什么功能；如果要用到某个网站，附上网址】
做完先在模拟器里测试，再打包成 .tideapp 文件给我。
```

电脑上需要有 [Node.js](https://nodejs.org) 22 或更新版本，以及 Chrome、Chromium 或 Edge，不用安装别的依赖。不用 Git 的话，可以[下载压缩包](https://github.com/jae-jae/tide-miniapp-sdk/releases/latest/download/tide-miniapp-sdk.zip)，解压后把文件夹交给 AI。

## 装到手机

- **传文件**：把 `.tideapp` 文件传到手机，在潮汐里打开「更多 → 小程序 → 从文件导入」。
- **直接推送**：在潮汐里打开「更多 → 小程序 → 开发模式」，点「复制给 AI」，把内容发给电脑上的 AI。之后每次修改，AI 都能直接装到手机上，并查看日志和截图。手机和电脑要在同一个网络，使用时让潮汐留在前台。

## 发现与分享

可以在 GitHub 的 [`tide-miniapp`](https://github.com/topics/tide-miniapp) 标签页浏览社区分享的潮汐小程序。如果你把自己的小程序或订阅源公开分享到 GitHub，给仓库加上 `tide-miniapp` 标签，并在 README 里放好 `apps.json` 订阅链接或 `.tideapp` 下载入口，方便其他潮汐用户找到并安装。

## 小程序出错时

点小程序右上角的「⋯」，选「复制错误报告」，把内容发给 AI 让它修好并重新打包，再导入一次就会覆盖更新，收藏和进度都会保留。

## 里面有什么

除本页外，文档都是英文，AI 可以直接读，也可以让它用中文讲给你听。

| 位置 | 内容 |
|---|---|
| [docs/GUIDE.md](docs/GUIDE.md) | 给使用者：提需求、安装、更新、订阅和修复 |
| [AGENTS.md](AGENTS.md)、[docs/AGENTS.md](docs/AGENTS.md) | 给 AI：怎么做一个小程序 |
| [SPEC.md](SPEC.md) | 小程序的完整规范 |
| [template/](template) | 新小程序的起点 |
| [examples/](examples) | 两个完整的示例 |
| [sdk/](sdk) | 模拟器、检查、打包和推送工具，用法见 [sdk/README.md](sdk/README.md) |

## 许可证

[MIT](LICENSE)
