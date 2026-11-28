// Builds the Firefox variant from the regular webpack output in build/.
// Copies build/ to build-firefox/ and rewrites manifest.json for Firefox (MV3).
// The Chrome manifest stays the single source of truth for name, version and CSP.
import { cpSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';

const SRC = 'build';
const OUT = 'build-firefox';
const GECKO_ID = process.env.FIREFOX_ADDON_ID || 'zano-companion-firefox@fork.local';

if (!existsSync(`${SRC}/manifest.json`)) {
	console.error(`${SRC}/manifest.json not found; run "npm run build" first`);
	process.exit(1);
}

rmSync(OUT, { recursive: true, force: true });
cpSync(SRC, OUT, { recursive: true });

const manifest = JSON.parse(readFileSync(`${OUT}/manifest.json`, 'utf8'));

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
console.log(`Firefox build written to ${OUT}/ (add-on id ${GECKO_ID})`);
