# Zano Companion (Unofficial)

An unofficial, community-maintained Firefox port of [Zano Companion](https://github.com/hyle-team/zano-extension), the browser extension that connects Zano dApps to your Zano desktop wallet.

> **Not affiliated with or endorsed by the Zano project.** The official extension is Chrome-only and published by the Zano team on the [Chrome Web Store](https://chromewebstore.google.com/detail/zano-companion/akcgnllhhhkcpmlenfpicmcpgfpindlb). Report problems with this Firefox build here, not to the Zano team.

## Install

- **Firefox Add-ons (recommended):** [install from addons.mozilla.org](https://addons.mozilla.org/firefox/addon/zano-companion-unofficial/). Signed by Mozilla, updates automatically.
- **Signed .xpi:** download from [Releases](https://github.com/stelliedan/zano-extension/releases) and open it in Firefox.

Requirements: Firefox 128 or newer (desktop), and the [Zano desktop wallet](https://zano.org) running on the same computer.

## How it connects to the wallet (read this)

The Zano desktop wallet only accepts requests from the official Chrome extension, which it checks through the HTTP `Origin` header. Firefox gives every extension a random `moz-extension://` origin, so this build uses the `webRequest` permission to set `Origin: chrome-extension://akcgnllhhhkcpmlenfpicmcpgfpindlb` on **its own** requests to `localhost` / `127.0.0.1`. It does not change headers on any website's requests. See [src/background/firefoxOrigin.ts](src/background/firefoxOrigin.ts).

What this means for you:

- The wallet treats this add-on as the official Companion. Only install it from addons.mozilla.org or this repository's Releases.
- A future wallet release could change that check and break this build until it is updated.
- Don't run the wallet with `--unsecure-disable-extension-id-check`; this build does not need it.

## Privacy

No analytics or tracking. Network requests go to your local wallet (`localhost`), CoinGecko (ZANO price), `api.zano.org` (asset whitelist) and `explorer.zano.org` (asset prices; it sees the asset IDs looked up). Details in [PRIVACY.md](PRIVACY.md).

## Differences from the Chrome extension

- Firefox build script and manifest ([scripts/build-firefox.mjs](scripts/build-firefox.mjs)): own name, add-on ID and version.
- Its own add-on icon ([firefox/icons/icon.svg](firefox/icons/icon.svg)). The Zano logo is not used as the add-on icon.
- Origin rewrite for the local wallet (above).
- Fixes found during Firefox testing, which also apply to the Chrome build here: exact amounts on consent screens, unknown assets rejected before the approval popup, TRANSFER without `assetId` treated as native ZANO.

Based on upstream 1.3.5. Firefox releases add a fourth version part (1.3.5.1, 1.3.5.2, ...).

## Build from source

Node.js 22 and npm 10.

```
npm ci
npm run build:firefox     # output: build-firefox/
npm run lint:firefox      # web-ext lint
npm run package:firefox   # zip: dist-firefox/
```

To try it unsigned: open `about:debugging` > This Firefox > Load Temporary Add-on, and pick `build-firefox/manifest.json`. The Chrome build is still `npm run build` (output: `build/`).

Instructions for Mozilla reviewers: [firefox/AMO-BUILD-INSTRUCTIONS.md](firefox/AMO-BUILD-INSTRUCTIONS.md).

## Reporting issues

Use [Issues](https://github.com/stelliedan/zano-extension/issues). Include your Firefox version, wallet version, and whether you're on mainnet or testnet.

## License

MIT, see [LICENSE](LICENSE). Original work © Zano Project (hyle-team) and contributors; Firefox port © stelliedan. "Zano" is used only to describe compatibility with the Zano wallet.
