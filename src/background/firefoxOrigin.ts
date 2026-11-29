// Firefox support: the Zano desktop wallet only accepts RPC requests whose Origin header
// is the Chrome Web Store extension's origin (see extension_http_origin_verifier.h in
// hyle-team/zano). Firefox gives every install a random moz-extension://<uuid> origin, so
// on Firefox the background rewrites Origin on its own requests to the local wallet.
//
// Scope is deliberately narrow: only loopback hosts, and only requests that this
// extension itself started (a web page's requests carry the page as originUrl, and
// pages cannot set Origin themselves). The wallet's per-request JWT is unaffected.
// On Chrome this is a no-op: the Chrome build has no webRequest permission.

export const WALLET_EXTENSION_ORIGIN = 'chrome-extension://akcgnllhhhkcpmlenfpicmcpgfpindlb';

const WALLET_URL_PATTERNS = ['http://localhost/*', 'http://127.0.0.1/*'];

interface FirefoxRequestDetails extends chrome.webRequest.WebRequestHeadersDetails {
	originUrl?: string;
}

export function isFirefox(): boolean {
	return chrome.runtime.getURL('/').startsWith('moz-extension://');
}

export function installWalletOriginRewrite(): boolean {
	if (!isFirefox() || !chrome.webRequest?.onBeforeSendHeaders) return false;

	const ownOrigin = new URL(chrome.runtime.getURL('/')).origin;

	const isOwnRequest = (details: FirefoxRequestDetails): boolean => {
		const initiator = details.originUrl ?? details.initiator;
		if (!initiator) return false;
		try {
			return new URL(initiator).origin === ownOrigin;
		} catch {
			return false;
		}
	};

	chrome.webRequest.onBeforeSendHeaders.addListener(
		(details: FirefoxRequestDetails) => {
			if (!isOwnRequest(details)) return {};
			const requestHeaders = (details.requestHeaders ?? []).filter(
				(h) => h.name.toLowerCase() !== 'origin',
			);
			requestHeaders.push({ name: 'Origin', value: WALLET_EXTENSION_ORIGIN });
			return { requestHeaders };
		},
		{ urls: WALLET_URL_PATTERNS },
		['blocking', 'requestHeaders'],
	);
	return true;
}
