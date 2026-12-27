# Tide 小程序桌面端 SDK 

供开发者与 AI 在电脑端编写、校验、打包、模拟运行与自动化测试 Tide 小程序的 Node.js 桌面工具链（Node 22+，零第三方依赖）。

## 环境要求

- Node.js >= 22.0.0（使用内置 ESM、`fetch`、`WebSocket`、`node:zlib`）
- 本机安装 Google Chrome / Chromium / Microsoft Edge（用于 `embed` 视频解析与 `tideapp run` 自动化测试；可通过 `CHROME_PATH` 环境变量覆盖）

## 命令一览

可以直接运行 `sdk/bin/tideapp.mjs`（或在 `sdk/` 目录执行 `npm link` 后直接使用 `tideapp`）。

### 1. 创建小程序项目 (`new`)

从 `template/` 创建新的小程序目录，并写入 `id` 与 `name`（名称写在 `i18n.json` 里，每种语言先填同一个）：

```bash
node sdk/bin/tideapp.mjs new ./my-app --id com.example.myapp --name "我的小程序"
```

### 2. 规范检查 (`check`)

校验目录或 `.tideapp` 压缩包，覆盖 `SPEC.md` 的全部规则（清单字段、包大小与文件数限制、路径安全、正方形 PNG 图标尺寸、CSP 内联脚本/事件/外链样式/`eval` 静态扫描、未知字段、`i18n.json` 的格式与漏翻、引用了不存在的文案、未声明域名 `tide.fetch` 以及缺少 `login` 权限等警告）：

```bash
node sdk/bin/tideapp.mjs check ./my-app
node sdk/bin/tideapp.mjs check ./my-app.tideapp --json
```

存在错误时返回非零退出码。

### 3. 打包 (`.tideapp`) (`pack`)

先执行 `check`，通过后生成确定性时间戳、跳过 dotfiles 的 `.tideapp`（标准 ZIP）：

```bash
node sdk/bin/tideapp.mjs pack ./my-app -o /tmp/my-app.tideapp
unzip -t /tmp/my-app.tideapp
```

### 4. 生成订阅 (`feed`)

把多个小程序（文件夹、`.tideapp`，或放着它们的上级文件夹）打包到同一个输出目录，并写出订阅清单 `apps.json`。把整个目录上传到任意 https 静态托管，`apps.json` 的地址就是订阅链接：

```bash
node sdk/bin/tideapp.mjs feed ./app-one ./app-two --name "我的小程序" -o ./site
```

有 `i18n.json` 的小程序，各语言的名称会一起写进清单。再次运行会沿用上次的名称；内容变了但版本号没变、或上次的小程序这次没有列出时会给出提醒。格式见 `SPEC.md` 的「Subscription」。

### 5. 本地模拟器 (`dev`)

启动双源隔离的本地开发服务器（独立 app 源 + 精确 CSP、402×874 手机壳、84×34 右上角胶囊、16:9 顶部停靠播放器、实时日志与 `tide.*` 调用面板、清空缓存与「重新打开」按钮、`tide.login` 窗口控制、文件变更自动刷新）：

```bash
node sdk/bin/tideapp.mjs dev ./my-app --open
node sdk/bin/tideapp.mjs dev ./my-app --port 4173 --dark --lang zh-Hans
```

工具栏里可以切换语言，小程序会像在手机上那样重新打开。`--lang` 不写时用 `i18n.json` 的默认语言。

### 6. 登录与网站验证 (`login`)

打开使用 SDK 独立浏览器配置（`~/.tideapp/chrome`，可用 `TIDEAPP_PROFILE` 覆盖，权限 `0700`）的可见 Chrome 窗口，用于完成登录或站点人机验证；完成后 `dev` 与 `run` 会复用这份 Cookie 状态：

```bash
node sdk/bin/tideapp.mjs login ./my-app https://site.example/login [--until https://site.example/me]
```

### 7. 无头浏览器自动化测试 (`run`)

按步骤 JSON 驱动无头 Chrome 操作小程序（真实鼠标/键盘事件），输出手机截图与 `report.json`；支持 `--light`（默认）、`--dark` 与 `--both`（同时跑浅色和深色并分别输出到 `<out>/light` 与 `<out>/dark`），`--lang` 指定语言。无头模式不会弹出登录/验证窗口，遇到验证或 `tide.login` 会在报告中提示运行 `tideapp login <dir> <url>`。任何步骤失败或未捕获的页面错误均返回非零退出码；若用例有意触发页面/CSP 错误（如一致性测试），可在 JSON 顶层设置 `{ "allowErrors": true, "steps": [...] }`：

```bash
node sdk/bin/tideapp.mjs run ./my-app --steps /tmp/steps.json --out /tmp/run-out --both
```

`steps.json` 支持的步骤：
- `tap`：`{ "tap": ".btn" }` 或 `{ "tap": { "text": "开始看" } }`
- `type`：`{ "type": "海贼王", "selector": "input[type=search]" }`
- `press`：`{ "press": "Enter" }`
- `scroll`：`{ "scroll": { "y": 400 } }`
- `wait`：`{ "wait": 500 }`、`{ "wait": ".card" }`、`{ "wait": { "player": "playing" } }`
- `screenshot`：`{ "screenshot": "home" }`
- `eval`：`{ "eval": "document.title" }`
- `expect`：`{ "expect": "document.querySelectorAll('.card').length > 0" }`
- `player`：`{ "player": "next" }`（点击播放器控制按钮：`play` / `next` / `close` / `mute`）
- `resume`：`{ "resume": { "away": 600000 } }`（触发 `tide.app.onresume`）

### 8. 推送到手机 (`push`、`log`、`shot`)

手机上打开「更多 → 小程序 → 开发模式」，把显示的地址交给 `--to`（或环境变量 `TIDEAPP_DEVICE`），就能直接安装到手机并看到日志：

```bash
node sdk/bin/tideapp.mjs push ./my-app --to http://192.168.1.20:8787/abcd…            # 检查、打包、安装、打开，再打印 3 秒日志（--log 秒数）
node sdk/bin/tideapp.mjs push ./my-app --to http://192.168.1.20:8787/abcd… --watch    # 文件一改就重新推送，并持续打印日志
node sdk/bin/tideapp.mjs log --to http://192.168.1.20:8787/abcd…                      # 只看日志，--watch 持续打印
node sdk/bin/tideapp.mjs shot --to http://192.168.1.20:8787/abcd… -o phone.png        # 截取手机上小程序的画面
```

第一次推送要在手机上确认，之后直接更新；要求更多网站或权限时会再次询问。潮汐需要留在前台，手机和电脑要在同一网络。没有 SDK 时也可以用 `curl`，直接打开这个地址就能看到用法。

## 运行 SDK 自测

```bash
node --test sdk/test/*.test.mjs
```
