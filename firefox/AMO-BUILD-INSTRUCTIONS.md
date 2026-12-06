# Build instructions for Mozilla reviewers

This reproduces `zano-companion-firefox-1.3.5.2.zip` from `zano-companion-firefox-1.3.5.2-source.zip`.

Requirements: Node.js 22 and npm 10 (Linux, macOS or Windows). This differs from the default reviewer environment (Node 24 / npm 11); please use Node 22 / npm 10, which is what the uploaded package was built with.

```
unzip zano-companion-firefox-1.3.5.2-source.zip -d src && cd src
HUSKY=0 npm ci
npm run build:firefox      # webpack production build, then writes the Firefox manifest
npm run package:firefox    # zips build-firefox/ to dist-firefox/
```

The extension is the contents of `build-firefox/`. All dependencies are pinned in `package-lock.json`.

- The Firefox manifest is generated from `public/manifest.json` by `scripts/build-firefox.mjs`.
- The `webRequest` / `webRequestBlocking` permissions are used only in `src/background/firefoxOrigin.ts`. They set the `Origin` header on the extension's own requests to the user's local Zano wallet (`localhost` / `127.0.0.1`). The wallet only accepts requests carrying that origin.
- The add-on icon is `firefox/icons/icon-*.png`, rendered from `firefox/icons/icon.svg`; the build script copies them in.
