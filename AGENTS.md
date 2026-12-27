# Tide mini app SDK

You are building a mini app for the Tide browser.

1. **Get the tools.** If you only have the address of this repository, clone it (`git clone https://github.com/jae-jae/tide-miniapp-sdk`), or download and unpack
   https://github.com/jae-jae/tide-miniapp-sdk/releases/latest/download/tide-miniapp-sdk.zip. If it is here already, `git pull` first: the contract grows with Tide.
   Check for Node.js 22 or later (`node --version`) and for Chrome, Chromium or Edge; ask the user to install what is missing. There is nothing else to install.
2. **Read** `docs/AGENTS.md` (how to build one, step by step) and `SPEC.md` (the exact contract) before you start.
3. **Build** in a folder of its own, outside `sdk/`, `template/` and `examples/`, and do not change those. Start with `node sdk/bin/tideapp.mjs new`;
   all commands: `node sdk/bin/tideapp.mjs --help`.
4. **Test** in the simulator with `tideapp run` and look at the screenshots, then `tideapp pack`. Tell the user where the `.tideapp` file is and how to install it.

Answer in the language of the user, and make that the default language of the mini app. Tide shows its menus in its own language; these documents use the English names.
