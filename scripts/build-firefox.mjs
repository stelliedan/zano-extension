// Builds the Firefox variant from the regular webpack output in build/.
// Copies build/ to build-firefox/ and rewrites manifest.json for Firefox (MV3).
// The Chrome manifest stays the source of truth for the CSP, content scripts and base version.
// Name, version suffix, description and icons are overridden below:
// this is an unofficial community build and must not look like the Zano team's extension.
import { cpSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';

const SRC = 'build';
const OUT = 'build-firefox';
// Permanent once published on addons.mozilla.org. Do not change after the first upload.
const GECKO_ID = process.env.FIREFOX_ADDON_ID || 'zano-companion-community@stelliedan.github.io';

// AMO rejects add-on names that contain the Mozilla or Firefox trademarks.
const FIREFOX_NAME = 'Zano Companion (Unofficial)';
const FIREFOX_DESCRIPTION =
	'Unofficial community Firefox port of Zano Companion. Not affiliated with or endorsed by Zano.';
// Upstream version plus a fourth part for Firefox releases (1.3.5 -> 1.3.5.1, 1.3.5.2, ...).
const FIREFOX_REVISION = 3;
// Original icon (firefox/icons/icon.svg). The Zano logo is not used for the add-on icon: the
// Zano media kit says not to alter the logo and to ask the team before non-standard use.
const ICON_SIZES = [16, 32, 48, 64, 96, 128];

if (!existsSync(`${SRC}/manifest.json`)) {
	console.error(`${SRC}/manifest.json not found; run "npm run build" first`);
	process.exit(1);
}

rmSync(OUT, { recursive: true, force: true });
cpSync(SRC, OUT, { recursive: true });

const manifest = JSON.parse(readFileSync(`${OUT}/manifest.json`, 'utf8'));

manifest.name = FIREFOX_NAME;
manifest.description = FIREFOX_DESCRIPTION;
manifest.version = `${manifest.version}.${FIREFOX_REVISION}`;

const icons = {};
for (const size of ICON_SIZES) {
	cpSync(`firefox/icons/icon-${size}.png`, `${OUT}/images/firefox-icon-${size}.png`);
	icons[size] = `images/firefox-icon-${size}.png`;
}
for (const size of [16, 48, 128]) rmSync(`${OUT}/images/zano_${size}px.png`, { force: true });
manifest.icons = icons;
manifest.action = { ...manifest.action, default_icon: icons, default_title: FIREFOX_NAME };

cpSync('LICENSE', `${OUT}/LICENSE`);

// Firefox MV3 runs background scripts as an event page, not a service worker.
manifest.background = { scripts: [manifest.background.service_worker] };

// "network" is not a real permission. webRequest + webRequestBlocking are needed to set
// the Origin header the desktop wallet expects (see src/background/firefoxOrigin.ts).
manifest.permissions = ['storage', 'webRequest', 'webRequestBlocking'];
manifest.host_permissions = ['http://localhost/*', 'http://127.0.0.1/*'];

manifest.browser_specific_settings = {
	gecko: {
		id: GECKO_ID,
		// 128 is the first release with world: "MAIN" content scripts (inject.ts).
		strict_min_version: '128.0',
		data_collection_permissions: { required: ['none'] },
	},
};

writeFileSync(`${OUT}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(
	`Firefox build written to ${OUT}/ (${FIREFOX_NAME} ${manifest.version}, add-on id ${GECKO_ID})`,
);
