# Using Tide mini apps

A mini app is a small website packed into one `.tideapp` file. It can be a tool that works offline, or a news site or forum you read often with a screen made for your phone. It runs on your device in the Tide browser, and it can only reach the websites listed when you installed it.

## What you need

On your computer:
1. [Node.js](https://nodejs.org) 22 or later
2. Google Chrome, Chromium or Microsoft Edge, for the simulator and its screenshots
3. An AI coding agent that can run commands, such as Claude Code, Codex or Cursor. It downloads the tools from this repository by itself. If it cannot reach GitHub, give it the folder from the zip instead.

On your iPhone or iPad: the latest version of Tide.

## Ask for a mini app

Give this to the agent and replace the parts in brackets:

```text
Read https://github.com/jae-jae/tide-miniapp-sdk, clone it, and follow its AGENTS.md.
I want a Tide mini app for: [a website and its address, or an idea for a tool]
It should: [what you want to do with it, such as browse the front page, read comments, search, keep favorites]
Check the screens in the simulator in light and dark mode, fix what looks wrong, then pack it and tell me where the .tideapp file is.
```

For more than one language, just say so ("in English and Spanish"). The mini app then follows the language of Tide, with its name and description.

## Install it

Send the `.tideapp` file to your device with AirDrop, iCloud Drive, a cable or a chat app. Then do one of these:
- Tap the file in the Files app or after AirDrop, and open it with Tide.
- In Tide, open **More → Mini Apps → Import from Files** and pick it.

## Let the agent install it (Dev Mode)

The agent can also put every change on your phone by itself, and read the log and the screen:

1. Connect the phone and the computer to the same Wi-Fi. In Tide, open **More → Mini Apps → Dev Mode** and turn it on.
2. Tap **Copy for AI** and give the text to the agent.
3. The first time, your phone lists the websites and permissions the mini app asks for, and you agree. After that, changes go straight in. If it asks for more later, you are asked again.

Keep Tide open while you use it. The connection stops when you switch to another app or lock the phone, and comes back when you return. The computer only reaches the mini apps it pushed, not your pages or other mini apps.

The connection is not encrypted: use it on a network you trust and keep the address to yourself. If it got out, tap **Reset Address**. If the computer cannot connect, check that both are on the same network (guest Wi-Fi and VPNs often block this). On a Mac, also allow the app your agent runs in under **System Settings → Privacy & Security → Local Network**.

## Several mini apps in one link (subscriptions)

With a subscription link you add several mini apps at once, and new versions arrive by themselves. Ask the agent:

```text
Use node sdk/bin/tideapp.mjs feed to make a subscription of these mini apps: [folders]. Call it [My Mini Apps] and write it to the folder site.
```

1. Upload everything in `site` to any place that serves **https**, such as a GitHub repository or object storage. Anyone with the link can download these files, so leave out what should stay private. To try it at home, the agent can start an http server on your computer: `http://<address of the computer>:<port>/apps.json`. Http is not encrypted; Tide warns you once when you add it.
2. The link is the address of `apps.json`. On GitHub, the address of the page of that file works too.
3. In Tide, open **More → Mini Apps → Add Subscription Link** and paste it, or scan it as a QR code. Tide lists what each mini app can reach, and you choose which ones to add.

To update, ask the agent to raise the version of the mini app, run the same command and upload again. Tide checks once a day:
- A new version that asks for nothing more is installed by itself. Favorites and progress stay.
- A version that asks for more websites or permissions waits for you.
- Mini apps added to the subscription later are announced, and you decide.

## Discover and share

Browse mini apps shared by others on GitHub under the [`tide-miniapp`](https://github.com/topics/tide-miniapp) topic.

If you publish your own mini app or subscription publicly on GitHub, add the `tide-miniapp` topic to your repository and include the `apps.json` subscription link or `.tideapp` download link in the README so other Tide users can find and install it. Keep personal or private mini apps out of public repositories.

## Permissions and data

Before anything is installed or updated, Tide shows what the mini app asks for:
- **Websites**: it can read only the sites listed, and it does not see the cookies of your browser.
- **Login**: with this permission, Tide sends your login along to the listed sites. If you are not logged in, it opens the site's own page. The mini app never sees your password or cookies.
- **Checks that you are human**: Tide shows you the site's page and goes on when you have passed. During development, `node sdk/bin/tideapp.mjs login <folder> <address>` opens a browser window for this.
- **Player**: it can play video and audio in Tide's player.
- **Pages of the site inside the mini app**: with this permission, it can show pages of the listed sites, or the main part of them, inside its own screen, with your logins as in the browser. The mini app cannot see what is in them. Its menu says which site the content is from and opens the whole page. Any mini app can open a web page after you tap a link; that is the same as opening it in the browser.

What a mini app keeps is separate from every other mini app. In **About** you can clear its cache; favorites and progress stay. In **More → Mini Apps** you can disable a mini app or a whole subscription without losing data, and change the order on the start page.

## When something breaks

Websites change, and then a mini app may show an error or nothing at all:

1. Tap **⋯** at the top right of the mini app and choose **Copy Error Report**.
2. Paste it to the agent: "This Tide mini app reports an error. Compare the report with the website as it is now, fix it, test it and pack it again."
3. Import the new file over the old one. Your favorites and progress stay. For a subscription, raise the version and upload it again.
