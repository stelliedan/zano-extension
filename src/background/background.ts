import JSONbig from 'json-bigint';
// @ts-expect-error - Disabling TS error while importing /shared submodule
// due to global tsconfig "moduleResolution" prop is set to "node"
import { parseSecureMessageForSigning } from 'zano_web3/shared';
import {
	MAX_SERVICE_ENTRIES,
	MAX_SERVICE_ENTRY_FLAGS,
	SELF_ONLY_REQUESTS,
	WATCH_ONLY_BLOCKED_REQUESTS,
	ZANO_ASSET_ID,
} from '../constants';
import {
	AccessRequestType,
	BurnAssetDataType,
	ionicSwapType,
	PermissionType,
	RequestType,
	TransferDataType,
	GetWalletDataRes,
	SendResponse,
} from '../types/index';
import {
	fetchData,
	getWalletData,
	getWallets,
	getCurrentWalletFlags,
	resolveActiveWallet,
	getActiveWalletKey,
	selectWalletByKey,
	transfer,
	ionicSwap,
	ionicSwapAccept,
	signMessage,
	validateConnectKey,
	getAliasDetails,
	getSwapProposalInfo,
	getWhiteList,
	createAlias,
	addAssetToWhitelist,
	burnAsset,
	getAsset,
	updateAlias,
	getAliasByAddress,
} from './wallet';
import { installWalletOriginRewrite } from './firefoxOrigin';
import {
	isExtensionFrontend,
	isSecureOrigin,
	normalizeOrigin,
	truncateToDecimals,
} from '../app/utils/utils';
import {
	getPermissions,
	hasPermission,
	permissionMiddleware,
	permissionStoreKeyFor,
	PRIVATE_PERMISSIONS_STORAGE_KEY,
} from '../app/utils/permission';
import { RequestResponse } from '../types';

const POPUP_HEIGHT = 630;
const POPUP_WIDTH = 370;

const ZANO_ID = ZANO_ASSET_ID;

interface PopupRequest {
	windowId?: number;
	finalizer?: (data: unknown) => void;
	[key: string]: unknown;
}

interface ErrorMessages {
	console: string;
	response: string;
	reqNotFound: string;
}

type SavedRequestType =
	| 'IONIC_SWAP'
	| 'ACCEPT_IONIC_SWAP'
	| 'CREATE_ALIAS'
	| 'TRANSFER'
	| 'ASSETS_WHITELIST_ADD'
	| 'BURN_ASSET';

const savedRequests: Record<
	| 'IONIC_SWAP'
	| 'ACCEPT_IONIC_SWAP'
	| 'CREATE_ALIAS'
	| 'TRANSFER'
	| 'ASSETS_WHITELIST_ADD'
	| 'BURN_ASSET',
	Record<string, PopupRequest>
> = {
	IONIC_SWAP: {},
	ACCEPT_IONIC_SWAP: {},
	CREATE_ALIAS: {},
	TRANSFER: {},
	ASSETS_WHITELIST_ADD: {},
	BURN_ASSET: {},
};

function getServiceEntriesError(value: unknown): string | null {
	if (!Array.isArray(value)) {
		return 'service_entries must be an array of service entry objects';
	}

	if (value.length > MAX_SERVICE_ENTRIES) {
		return `service_entries must not contain more than ${MAX_SERVICE_ENTRIES} entries, got ${value.length}`;
	}

	for (let index = 0; index < value.length; index++) {
		const entry = value[index];

		if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
			return `service_entries[${index}] must be an object`;
		}

		const { service_id, instruction, body, flags, security } = entry as Record<string, unknown>;

		if (typeof service_id !== 'string') {
			return `service_entries[${index}].service_id must be a string`;
		}

		if (typeof body !== 'string') {
			return `service_entries[${index}].body must be a hex-encoded string`;
		}

		if (instruction !== undefined && typeof instruction !== 'string') {
			return `service_entries[${index}].instruction must be a string`;
		}

		if (security !== undefined && typeof security !== 'string') {
			return `service_entries[${index}].security must be a hex-encoded string`;
		}

		if (
			flags !== undefined &&
			(typeof flags !== 'number' ||
				!Number.isInteger(flags) ||
				flags < 0 ||
				flags > MAX_SERVICE_ENTRY_FLAGS)
		) {
			return `service_entries[${index}].flags must be an integer between 0 and ${MAX_SERVICE_ENTRY_FLAGS}`;
		}
	}

	return null;
}

// Amounts from dApps must be a plain decimal number before an approval popup opens. An
// object or other junk used to reach the approval screen and crash it (DecimalError).
function isValidAmount(value: unknown, { allowZero = false } = {}): boolean {
	if (typeof value === 'number') {
		return Number.isFinite(value) && (allowZero ? value >= 0 : value > 0);
	}
	if (typeof value !== 'string') return false;
	const text = value.trim();
	if (!/^\d+(\.\d+)?$/.test(text)) return false;
	return allowZero || Number(text) > 0;
}

async function getSpendBlockReason(): Promise<string | null> {
	try {
		const { isWatchOnly } = await getCurrentWalletFlags();

		return isWatchOnly ? 'No permissions' : null;
	} catch (error) {
		console.error('Failed to check wallet type:', error);
		return 'Failed to verify wallet type';
	}
}

const allPopupIds: number[] = [];

// Requests the user has already confirmed and that are now executing. Closing their
// popup must not report a denial, because the wallet call may still go through.
const inFlightRequestIds = new Set<string>();
class PopupRequestsMethods {
	static async onRequestCreate(
		requestType: SavedRequestType,
		request: { timeout?: number },
		sendResponse: (response: RequestResponse) => void,
		reqParams: PopupRequest,
	): Promise<void> {
		console.log('Creating request', reqParams);

		const boundWalletKey = await getActiveWalletKey();

		openWindow().then((requestWindow) => {
			const reqId = crypto.randomUUID();
			const req = {
				...reqParams,
				boundWalletKey,
				windowId: requestWindow.id,
				finalizer: (data: unknown) => sendResponse(data as RequestResponse),
			};

			allPopupIds.push(requestWindow.id as number);
			savedRequests[requestType][reqId] = req;

			if (typeof request.timeout === 'number') {
				setTimeout(() => {
					delete savedRequests[requestType][reqId];
					sendResponse({ error: 'Timeout exceeded' });
				}, request.timeout);
			}
		});
	}

	static getRequestsList(
		requestType: keyof typeof savedRequests,
		sendResponse: (response: { data: PopupRequest[] }) => void,
	): void {
		sendResponse({
			data: Object.entries(savedRequests[requestType]).map(([id, req]) => ({
				...req,
				id,
				finalize: undefined,
			})),
		});
	}

	static async onRequestFinalize(
		requestType: keyof typeof savedRequests,
		request: { id: string; success: boolean },
		sendResponse: (response: RequestResponse) => void,
		apiCallFunc: (req: PopupRequest) => Promise<unknown>,
		errorMessages: ErrorMessages,
	): Promise<void> {
		const reqId = request.id;
		const { success } = request;
		const req = savedRequests[requestType][reqId];

		function finalize(data: unknown) {
			if (req.finalizer) req.finalizer(data);
			delete savedRequests[requestType][reqId];
			inFlightRequestIds.delete(reqId);
			if (req.windowId) chrome.windows.remove(req.windowId);
		}

		if (req) {
			if (!success) {
				finalize({ error: 'Request denied by user' });
				sendResponse({ data: true });
			} else {
				inFlightRequestIds.add(reqId);
				try {
					// Refresh the cached wallet key from the companion before comparing it.
					await resolveActiveWallet();
					const currentWalletKey = await getActiveWalletKey();
					if (
						!req.boundWalletKey ||
						!currentWalletKey ||
						currentWalletKey !== req.boundWalletKey
					) {
						finalize({ error: 'Active wallet changed' });
						return sendResponse({ error: 'Active wallet changed' });
					}
				} catch (error) {
					console.error('Failed to verify active wallet:', error);
					finalize({ error: 'Failed to verify active wallet' });
					return sendResponse({ error: 'Failed to verify active wallet' });
				}

				const blockReason = await getSpendBlockReason();

				if (blockReason) {
					finalize({ error: blockReason });
					return sendResponse({ error: blockReason });
				}

				apiCallFunc(req)
					.then((data) => {
						finalize({ data });
						sendResponse({ data: true });
					})
					.catch((error) => {
						console.error(errorMessages.console, error);
						finalize({ error: errorMessages.response });
						sendResponse({ error: errorMessages.response });
					});
			}
		} else {
			sendResponse({ error: errorMessages.reqNotFound });
		}
	}
}

// windows.onBoundsChanged is Chrome-only; on Firefox, calling it would throw and stop the
// whole background script from loading, so popups are simply resizable there.
chrome.windows.onBoundsChanged?.addListener((window) => {
	if (
		allPopupIds.includes(window.id as number) &&
		window.width !== POPUP_WIDTH &&
		window.height !== POPUP_HEIGHT
	) {
		chrome.windows.update(window.id as number, {
			width: POPUP_WIDTH,
			height: POPUP_HEIGHT,
		});
	}
});

installWalletOriginRewrite();

// eslint-disable-next-line no-undef
chrome.runtime.onStartup.addListener(() => {
	console.log('Background script loaded on startup');
});

interface Credentials {
	port: number;
	token?: string;
}

const defaultCredentials: Credentials = {
	port: 11211,
};

export let apiCredentials: Credentials = { ...defaultCredentials };

interface UserData {
	password?: string;
	apiCredentials?: Credentials;
}

const defaultUserData: UserData = { password: undefined };

async function setUserData(state: UserData): Promise<void> {
	await new Promise((resolve) => {
		chrome.storage.local.set({ userData: state }, resolve as () => void);
	});
}

async function getUserData(): Promise<UserData> {
	return new Promise((resolve) => {
		chrome.storage.local.get('userData', (result) => {
			resolve(result.userData || defaultUserData);
		});
	});
}

// userData holds independently updated fields (password, apiCredentials). Unlock saves the
// password while the popup saves wallet credentials at the same moment; two unserialized
// read-modify-write updates let the later one overwrite the earlier, dropping the password
// and locking the extension again on the next open. Run updates one at a time.
let userDataQueue: Promise<void> = Promise.resolve();

function updateUserData(newData: Partial<UserData>): Promise<void> {
	const run = userDataQueue.then(async () => {
		const currentData = await getUserData();
		await setUserData({ ...currentData, ...newData });
	});
	userDataQueue = run.catch(() => undefined);
	return run;
}

async function recoverApiCredentials(): Promise<void> {
	apiCredentials = (await getUserData()).apiCredentials || defaultCredentials;
}

chrome.runtime.onStartup.addListener(() => {
	chrome.storage.local.remove(PRIVATE_PERMISSIONS_STORAGE_KEY);
	chrome.storage.local.remove('userData', () => {
		console.log('State cleared on browser startup');
	});
});

// Install, update and Firefox temporary-add-on reloads do not fire onStartup, so the saved
// session (password and wallet credentials) survived them and the extension opened
// unlocked. Clear it here too, so the wallet always asks for the password again.
chrome.runtime.onInstalled.addListener(() => {
	chrome.storage.local.remove(PRIVATE_PERMISSIONS_STORAGE_KEY);
	chrome.storage.local.remove('userData', () => {
		console.log('State cleared on install or update');
	});
	apiCredentials = { ...defaultCredentials };
});

interface SignReqFinalizer {
	[key: string]: (data: unknown) => void;
}

const signReqFinalizers: SignReqFinalizer = {};
const signReqs: {
	id: string;
	windowId: number;
	message: string;
	host: string;
	secure: boolean;
	boundWalletKey: string | null;
}[] = [];

function openWindow(): Promise<chrome.windows.Window> {
	return chrome.windows.create({
		url: chrome.runtime.getURL('index.html'),
		type: 'popup',
		width: POPUP_WIDTH,
		height: POPUP_HEIGHT,
	});
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
	(async () => {
		try {
			await processRequest(request, sender, sendResponse);
		} catch (error) {
			console.error('Unhandled error in processRequest:', error);
			sendResponse({ error: 'UNHANDLED_ERROR' });
		}
	})();
	return true;
});

const accessReqs: AccessRequestType[] = [];

const accessReqFinalizers: Record<string, (data: RequestResponse) => void> = {};

// Closing an approval popup without choosing counts as a denial, so the dApp gets an
// answer and the request does not stay queued. Requests already confirmed (in flight)
// are left to finish and report their real result.
chrome.windows.onRemoved.addListener((windowId) => {
	// The private browsing session ends with its last window; its grants end with it.
	chrome.windows.getAll().then((windows) => {
		if (!windows.some((w) => w.incognito)) {
			chrome.storage.local.remove(PRIVATE_PERMISSIONS_STORAGE_KEY);
		}
	});

	const popupIndex = allPopupIds.indexOf(windowId);
	if (popupIndex !== -1) allPopupIds.splice(popupIndex, 1);

	for (const [index, req] of [...accessReqs.entries()].reverse()) {
		if (req.windowId === windowId && !inFlightRequestIds.has(req.id)) {
			accessReqFinalizers[req.id]?.({ error: 'User rejected the access request' });
			delete accessReqFinalizers[req.id];
			accessReqs.splice(index, 1);
		}
	}

	for (let i = signReqs.length - 1; i >= 0; i--) {
		const req = signReqs[i];
		if (req.windowId === windowId && !inFlightRequestIds.has(req.id)) {
			signReqFinalizers[req.id]?.({ error: 'Sign request denied by user' });
			delete signReqFinalizers[req.id];
			signReqs.splice(i, 1);
		}
	}

	for (const requests of Object.values(savedRequests)) {
		for (const [id, req] of Object.entries(requests)) {
			if (req.windowId === windowId && !inFlightRequestIds.has(id)) {
				req.finalizer?.({ error: 'Request denied by user' });
				delete requests[id];
			}
		}
	}
});

async function requestAccess(
	request: { permissions?: { type: PermissionType }[] },
	sender: chrome.runtime.MessageSender,
): Promise<RequestResponse> {
	if (!sender.origin && !sender.url) {
		return { error: 'Unknown origin' };
	}

	const allowedPermissions: PermissionType[] = ['general', 'balance', 'history'];
	const { permissions } = request;

	if (
		!Array.isArray(permissions) ||
		permissions.length === 0 ||
		permissions.some((permission) => !allowedPermissions.includes(permission.type))
	) {
		return {
			error: 'Invalid or empty permissions',
		};
	}

	const uniqueTypes = [...new Set(permissions.map((permission) => permission.type))];
	const cleanPermissions = uniqueTypes.map((type) => ({ type }));

	const origin = normalizeOrigin(sender.origin || new URL(sender.url!).origin);

	if (!isSecureOrigin(origin)) {
		return { error: 'Only HTTPS origins are allowed' };
	}

	const wallet = await getWalletData();
	const { address } = wallet;

	const permissionStoreKey = permissionStoreKeyFor(sender);
	const existing = await getPermissions(origin, address, permissionStoreKey);
	const alreadyApproved = cleanPermissions.every((permission) =>
		existing.includes(permission.type),
	);

	if (alreadyApproved) {
		return { success: true };
	}

	if (accessReqs.some((pendingRequest) => pendingRequest.origin === origin)) {
		return { error: 'Request already pending' };
	}

	const boundWalletKey = await getActiveWalletKey();

	return new Promise((resolve) => {
		openWindow()
			.then((requestWindow) => {
				const id = crypto.randomUUID();

				const { hostname } = new URL(origin);
				const favicon = `https://www.google.com/s2/favicons?domain=${hostname}&sz=32`;

				accessReqFinalizers[id] = (result) => resolve(result);

				accessReqs.push({
					id,
					windowId: Number(requestWindow.id),
					origin,
					hostname,
					favicon,
					permissions: cleanPermissions,
					boundWalletKey,
					boundAddress: address,
					permissionStoreKey,
				});
			})
			.catch((error) => {
				console.error('Error opening access request window:', error);
				resolve({ error: 'Failed to open access request window' });
			});
	});
}

async function processRequest(
	request: RequestType,
	sender: chrome.runtime.MessageSender,
	sendResponse: SendResponse,
) {
	const isFromExtensionFrontend = isExtensionFrontend(sender);

	if (!isFromExtensionFrontend) {
		// Custom fee is not supported.
		delete (request as unknown as Record<string, unknown>).fee;

		await recoverApiCredentials();
	}

	if (SELF_ONLY_REQUESTS.includes(request.method) && !isFromExtensionFrontend) {
		return sendResponse({ error: 'Unauthorized request' });
	}

	const allowed = await permissionMiddleware(
		request,
		sender,
		sendResponse,
		(requiredPermissions) =>
			requestAccess(
				{
					permissions: requiredPermissions.map((type) => ({ type })),
				},
				sender,
			),
	);

	if (!allowed) return;

	if (WATCH_ONLY_BLOCKED_REQUESTS.includes(request.method)) {
		const { isWatchOnly } = await getCurrentWalletFlags();

		if (isWatchOnly) {
			return sendResponse({
				error: 'No permissions',
			});
		}
	}

	switch (request.method) {
		case 'SET_API_CREDENTIALS':
			apiCredentials = {
				...(apiCredentials || {}),
				...request.credentials,
			};
			updateUserData({
				apiCredentials,
			})
				.then(() => {
					sendResponse({ success: true });
				})
				.catch(() => {
					sendResponse({ error: 'Failed to save credentials' });
				});
			break;

		case 'PING_WALLET':
			// Health check through a protected, read-only RPC call, so it passes only when the
			// wallet is reachable and accepts this extension's credentials (origin + signed
			// token). Plain /ping reported failure against working wallets, and mw_get_wallets
			// does not prove the credentials are valid.
			fetchData('getaddress')
				.then(async (res) => {
					if (!res.ok) return false;
					const body = await res.json();
					return !body?.error && typeof body?.result?.address === 'string';
				})
				.catch(() => false)
				.then((ok) => sendResponse({ data: ok }));
			break;

		case 'REQUEST_ACCESS': {
			sendResponse(await requestAccess(request, sender));
			break;
		}

		case 'GET_ACCESS_REQUESTS': {
			sendResponse({ data: accessReqs });
			break;
		}

		case 'FINALIZE_REQUEST_ACCESS': {
			const { id, success } = request;

			const req = accessReqs.find((r) => r.id === id);

			if (!req) {
				return sendResponse({ error: 'Request not found' });
			}

			const finalize = (data: RequestResponse) => {
				accessReqFinalizers[id]?.(data);
				delete accessReqFinalizers[id];
				accessReqs.splice(accessReqs.indexOf(req), 1);
				inFlightRequestIds.delete(id);

				chrome.windows.remove(req.windowId);
			};

			if (!success) {
				finalize({ error: 'User rejected the access request' });
				return sendResponse({ data: true });
			}

			inFlightRequestIds.add(id);

			try {
				const currentWalletKey = await getActiveWalletKey();

				if (
					!req.boundWalletKey ||
					!currentWalletKey ||
					currentWalletKey !== req.boundWalletKey
				) {
					finalize({ error: 'Active wallet changed' });
					return sendResponse({ error: 'Active wallet changed' });
				}
			} catch (error) {
				console.error('Failed to verify active wallet:', error);
				finalize({ error: 'Failed to verify active wallet' });
				return sendResponse({ error: 'Failed to verify active wallet' });
			}

			const address = req.boundAddress;

			const storeKey = req.permissionStoreKey;
			const stored = await chrome.storage.local.get(storeKey);
			const map = stored[storeKey] || {};
			const origin = normalizeOrigin(req.origin);
			const newPermissions = req.permissions || [];

			if (!map[origin]) {
				map[origin] = {};
			}

			const existing = map[origin][address] || [];

			const merged = [
				...existing,
				...newPermissions.filter(
					(p) => !existing.some((e: { type: string }) => e.type === p.type),
				),
			];

			map[origin][address] = merged;

			await chrome.storage.local.set({ [storeKey]: map });

			finalize({ success: true });
			sendResponse({ success: true });

			break;
		}

		case 'GET_PERMISSIONS': {
			try {
				if (!sender.origin && !sender.url) {
					return sendResponse({ data: [] });
				}

				const origin = normalizeOrigin(sender.origin || new URL(sender.url!).origin);
				const addressResponse = await fetchData('getaddress');
				const addressParsed = await addressResponse.json();
				const address = addressParsed?.result?.address;
				const permissions = address
					? await getPermissions(origin, address, permissionStoreKeyFor(sender))
					: [];

				sendResponse({
					data: permissions,
				});
			} catch {
				sendResponse({ data: [] });
			}

			break;
		}

		case 'SET_ACTIVE_WALLET': {
			if (!request.walletKey) {
				return sendResponse({ error: 'walletKey is required' });
			}

			try {
				await selectWalletByKey(request.walletKey);
				sendResponse({ data: true });
			} catch (error) {
				console.error('Error selecting wallet:', error);
				sendResponse({ error: 'An error occurred while selecting wallet' });
			}
			break;
		}

		case 'GET_WALLET_BALANCE':
			fetchData('getbalance')
				.then((response) => response.text())
				.then((response) => JSONbig.parse(response))
				.then((data) => {
					sendResponse({ data });
				})
				.catch((error) => {
					console.error('Error fetching wallets:', error);
					sendResponse({ error: 'An error occurred while fetching wallets' });
				});
			break;

		case 'GET_WALLETS':
			getWallets()
				.then((data) => {
					sendResponse({ data });
				})
				.catch((error) => {
					console.error('Error fetching wallets:', error);
					sendResponse({ error: 'An error occurred while fetching wallets' });
				});
			break;

		case 'GET_WALLET_DATA': {
			try {
				const origin = normalizeOrigin(sender.origin || new URL(sender.url!).origin);

				const data = await getWalletData();
				const perms = await getPermissions(
					origin,
					data.address,
					permissionStoreKeyFor(sender),
				);

				if (isFromExtensionFrontend) {
					return sendResponse({ data });
				}

				const filtered: GetWalletDataRes = {
					address: data.address,
					alias: data.alias,
				};

				if (hasPermission(perms, 'balance')) {
					filtered.balance = data.balance;
					filtered.assets = data.assets;
				}

				if (hasPermission(perms, 'history')) {
					filtered.transactions = data.transactions;
				}

				return sendResponse({ data: filtered });
			} catch (error) {
				console.error('Error fetching wallet data:', error);
				return sendResponse({
					error: 'Failed to get wallet data',
				});
			}
		}

		case 'SEND_TRANSFER':
			transfer(
				request.assetId,
				request.destination,
				request.amount,
				request.decimalPoint,
				request.comment ?? undefined,
			)
				.then((data) => {
					sendResponse({ data });
				})
				.catch(() => {
					sendResponse({ error: 'An error occurred while sending transfer' });
				});
			break;

		case 'GET_IONIC_SWAP_REQUESTS':
			PopupRequestsMethods.getRequestsList('IONIC_SWAP', sendResponse);
			break;

		case 'GET_ALIAS_CREATE_REQUESTS':
			PopupRequestsMethods.getRequestsList('CREATE_ALIAS', sendResponse);
			break;

		case 'FINALIZE_IONIC_SWAP_REQUEST': {
			PopupRequestsMethods.onRequestFinalize(
				'IONIC_SWAP',
				request,
				sendResponse,
				(req) => ionicSwap(req.swap as ionicSwapType),
				{
					console: 'Error creating ionic swap:',
					response: 'An error occurred while creating ionic swap',
					reqNotFound: 'Ionic swap request not found',
				},
			);

			break;
		}

		case 'IONIC_SWAP': {
			// Validated before the asset lookup, so a bad amount gets its own error instead of
			// being reported as an asset-fetch failure.
			if (
				!isValidAmount(request.destinationAssetAmount) ||
				!isValidAmount(request.currentAssetAmount)
			) {
				return sendResponse({ error: 'Invalid asset amounts' });
			}

			try {
				const destinationAsset = await getAsset(request.destinationAssetID);
				const currentAsset = await getAsset(request.currentAssetID);

				if (!destinationAsset || !currentAsset) {
					throw new Error('One or both assets not found');
				}

				request.destinationAssetAmount = truncateToDecimals(
					request.destinationAssetAmount || '0',
					destinationAsset.decimal_point,
				);
				request.currentAssetAmount = truncateToDecimals(
					request.currentAssetAmount || '0',
					currentAsset.decimal_point,
				);

				request.currentAsset = currentAsset;
				request.destinationAsset = destinationAsset;
			} catch {
				return sendResponse({ error: 'Failed to fetch one or both of assets' });
			}

			PopupRequestsMethods.onRequestCreate('IONIC_SWAP', request, sendResponse, {
				swap: request,
			});
			break;
		}

		case 'GET_TRANSFER_REQUEST': {
			PopupRequestsMethods.getRequestsList('TRANSFER', sendResponse);
			break;
		}

		case 'TRANSFER': {
			// No assetId means native ZANO. Set it explicitly so the consent screen's balance
			// check and the final transfer use the same asset (an omitted ID matched no balance,
			// showing "Insufficient balance" for a native transfer).
			if (!request.assetId) {
				request.assetId = ZANO_ID;
			}

			try {
				const asset = await getAsset(request.assetId);
				const walletData = await getWalletData();
				const { address } = walletData;
				console.log('asset to transfer:', asset);

				// No assetId means native ZANO. An assetId that the wallet does not know must
				// not fall back to ZANO on the consent screen.
				if (request.assetId && !asset) {
					throw new Error('Asset not found');
				}

				request.asset = asset || (await getAsset(ZANO_ID));
				request.sender = address || '';

				const decimal_point = request.asset?.decimal_point ?? 12;

				const destinations = request.destination
					? [{ address: request.destination, amount: request.amount }]
					: request.destinations;

				if (
					!Array.isArray(destinations) ||
					destinations.length === 0 ||
					destinations.some(
						(dest) => !dest || typeof dest.address !== 'string' || !dest.address.trim(),
					)
				) {
					throw new Error('Invalid destination(s)');
				}

				if (destinations.some((dest) => !isValidAmount(dest.amount))) {
					throw new Error('Invalid amount(s)');
				}

				const wrongDecimalPoint = destinations.some((dest) => {
					// eslint-disable-next-line @typescript-eslint/no-unused-vars
					const [_, dec] = dest.amount.toString().split('.');
					return dec && dec.length > decimal_point;
				});

				if (wrongDecimalPoint) {
					throw new Error('Invalid decimal amount(s)');
				}

				if (request.service_entries !== undefined) {
					const serviceEntriesError = getServiceEntriesError(request.service_entries);

					if (serviceEntriesError) {
						throw new Error(serviceEntriesError);
					}
				}

				if (
					request.service_entries_permanent !== undefined &&
					typeof request.service_entries_permanent !== 'boolean'
				) {
					throw new Error('service_entries_permanent must be a boolean');
				}
			} catch (e: unknown) {
				if (e instanceof Error) {
					return sendResponse({ error: e.message });
				}
				return sendResponse({ error: 'Unknown error occurred' });
			}

			PopupRequestsMethods.onRequestCreate('TRANSFER', request, sendResponse, {
				transfer: request,
			});
			break;
		}

		case 'FINALIZE_TRANSFER_REQUEST': {
			PopupRequestsMethods.onRequestFinalize(
				'TRANSFER',
				request,
				sendResponse,
				(req) => {
					const transferData = req.transfer;
					const {
						assetId,
						destination,
						amount,
						asset,
						comment,
						destinations,
						service_entries,
						service_entries_permanent,
					} = transferData as TransferDataType;

					const hasMultipleDestinations =
						Array.isArray(destinations) && destinations.length > 0;

					return transfer(
						assetId,
						hasMultipleDestinations ? undefined : destination,
						hasMultipleDestinations ? undefined : amount,
						asset?.decimal_point ?? 12,
						comment ?? undefined,
						hasMultipleDestinations ? destinations : [],
						service_entries,
						service_entries_permanent,
					);
				},
				{
					console: 'Error transfer:',
					response: 'An error occurred while sending transfer',
					reqNotFound: 'transfer request not found',
				},
			);
			break;
		}

		case 'GET_ACCEPT_IONIC_SWAP_REQUESTS':
			PopupRequestsMethods.getRequestsList('ACCEPT_IONIC_SWAP', sendResponse);
			break;

		case 'FINALIZE_ACCEPT_IONIC_SWAP_REQUEST': {
			PopupRequestsMethods.onRequestFinalize(
				'ACCEPT_IONIC_SWAP',
				request,
				sendResponse,
				(req) => ionicSwapAccept({ hex_raw_proposal: req.hex_raw_proposal }),
				{
					console: 'Error accepting ionic swap:',
					response: 'An error occurred while accepting ionic swap',
					reqNotFound: 'Ionic swap accept request not found',
				},
			);

			break;
		}

		case 'FINALIZE_ALIAS_CREATE': {
			PopupRequestsMethods.onRequestFinalize(
				'CREATE_ALIAS',
				request,
				sendResponse,
				async (req) =>
					createAlias({
						alias: String(req.alias),
						address: (await getWalletData()).address,
					}),
				{
					console: 'Error creating alias',
					response: 'An error occurred while creating alias',
					reqNotFound: 'Alias create request not found',
				},
			);

			break;
		}

		case 'REGISTER_ALIAS': {
			createAlias({
				address: String(request.address),
				alias: String(request.alias),
				comment: request.comment ? String(request.comment) : undefined,
			})
				.then((res) => sendResponse(res))
				.catch(() => sendResponse({ error: 'Internal error' }));
			break;
		}

		case 'UPDATE_ALIAS': {
			updateAlias({
				address: String(request.address),
				alias: String(request.alias),
				comment: request.comment ? String(request.comment) : undefined,
			})
				.then((res) => sendResponse(res))
				.catch(() => sendResponse({ error: 'Internal error' }));
			break;
		}

		case 'GET_ALIAS_BY_ADDRESS': {
			getAliasByAddress(String(request.address))
				.then((res) => sendResponse(res))
				.catch(() => sendResponse({ error: 'Internal error' }));
			break;
		}

		case 'IONIC_SWAP_ACCEPT': {
			try {
				const swapProposalRsp = await getSwapProposalInfo(request.hex_raw_proposal);
				const swapProposal = swapProposalRsp.result.proposal;

				if (!swapProposal) {
					throw new Error('Swap proposal not found');
				}

				request.swapProposal = swapProposal;

				const receivingAssetID = swapProposal?.to_finalizer?.[0]?.asset_id;
				const sendingAssetID = swapProposal?.to_initiator?.[0]?.asset_id;

				if (!receivingAssetID || !sendingAssetID) {
					throw new Error('Invalid swap proposal');
				}

				const receivingAsset = await getAsset(receivingAssetID);
				const sendingAsset = await getAsset(sendingAssetID);

				if (!receivingAsset || !sendingAsset) {
					throw new Error('One or both assets not found');
				}

				request.receivingAsset = receivingAsset;
				request.sendingAsset = sendingAsset;
			} catch {
				return sendResponse({
					error: 'Failed to fetch proposal or assets info',
				});
			}
			PopupRequestsMethods.onRequestCreate(
				'ACCEPT_IONIC_SWAP',
				request,
				sendResponse,
				request as unknown as PopupRequest,
			);
			break;
		}

		case 'SET_PASSWORD': {
			updateUserData({ password: request.password }).then(() => {
				sendResponse({ success: true });
			});
			break;
		}

		case 'GET_PASSWORD': {
			getUserData().then((userData) => {
				sendResponse({ password: userData?.password });
			});
			break;
		}

		case 'VALIDATE_CONNECT_KEY': {
			validateConnectKey(request.key)
				.then((res) => sendResponse(res))
				.catch(() => sendResponse({ error: 'Internal error' }));
			break;
		}

		case 'GET_ALIAS_DETAILS': {
			getAliasDetails(String(request.alias))
				.then((res) => sendResponse(res))
				.catch(() => sendResponse({ error: 'Internal error' }));
			break;
		}

		case 'GET_SIGN_REQUESTS': {
			sendResponse({ data: signReqs });
			break;
		}

		case 'FINALIZE_MESSAGE_SIGN': {
			const reqId = request.id;
			const { success } = request;
			const signReq = signReqs.find((req) => req.id === reqId);

			if (signReq && signReqFinalizers[reqId]) {
				// eslint-disable-next-line no-inner-declarations
				function finalize(data: unknown) {
					signReqFinalizers[reqId](data);
					inFlightRequestIds.delete(reqId);
					if (signReq) {
						signReqs.splice(signReqs.indexOf(signReq), 1);
						delete signReqFinalizers[reqId];
						chrome.windows.remove(signReq.windowId);
					}
				}

				if (!success) {
					finalize({ error: 'Sign request denied by user' });
					sendResponse({ data: true });
				} else {
					inFlightRequestIds.add(reqId);
					const { message, secure } = signReq;

					try {
						const currentWalletKey = await getActiveWalletKey();

						if (
							!signReq.boundWalletKey ||
							!currentWalletKey ||
							currentWalletKey !== signReq.boundWalletKey
						) {
							finalize({ error: 'Active wallet changed' });
							return sendResponse({ error: 'Active wallet changed' });
						}
					} catch (error) {
						console.error('Failed to verify active wallet:', error);
						finalize({ error: 'Failed to verify active wallet' });
						return sendResponse({ error: 'Failed to verify active wallet' });
					}

					const blockReason = await getSpendBlockReason();

					if (blockReason) {
						finalize({ error: blockReason });
						return sendResponse({ error: blockReason });
					}

					if (secure) {
						const parsedMessageResult = parseSecureMessageForSigning({
							message,
						});

						const parsingData = parsedMessageResult.success
							? parsedMessageResult.parsingResult
							: null;

						const canGoAheadWithSigning =
							parsedMessageResult.success &&
							parsingData !== null &&
							parsingData.isSecureMessage &&
							parsingData.isValidSecureMessage;

						if (!canGoAheadWithSigning) {
							finalize({
								error: 'The message failed security validation and cannot be signed',
							});
							sendResponse({
								error: 'The message failed security validation and cannot be signed',
							});
							return;
						}

						const messagePayload = parsingData.values;

						const walletData = await getWalletData();

						const isPayloadContentValid = messagePayload.address === walletData.address;

						if (!isPayloadContentValid) {
							finalize({
								error: 'The message payload content is invalid and cannot be signed',
							});
							sendResponse({
								error: 'The message payload content is invalid and cannot be signed',
							});
							return;
						}
					}

					signMessage(message)
						.then((data) => {
							finalize({ data });
							sendResponse({ data: true });
						})
						.catch((error) => {
							console.error('Error signing message:', error);

							finalize({
								error: 'An error occurred while signing message',
							});

							sendResponse({
								error: 'An error occurred while signing message',
							});
						});
				}
			} else {
				return sendResponse({ error: 'Sign request not found' });
			}

			break;
		}

		case 'REQUEST_MESSAGE_SIGN': {
			const originURL = new URL(sender.origin ?? '');
			const { origin, host } = originURL;

			const walletData = await getWalletData();

			const parsedMessageResult = parseSecureMessageForSigning({
				message: String(request.message),
			});

			const parsingData = parsedMessageResult.success
				? parsedMessageResult.parsingResult
				: null;

			const canGoAheadWithSigning =
				parsedMessageResult.success &&
				parsingData !== null &&
				((parsingData.isSecureMessage && parsingData.isValidSecureMessage) ||
					!parsingData.isSecureMessage);

			if (!canGoAheadWithSigning) {
				return sendResponse({
					error: 'The message failed security validation and cannot be signed',
				});
			}

			const isInSecureMode = parsingData.isSecureMessage && parsingData.isValidSecureMessage;

			if (isInSecureMode) {
				const messagePayload = parsingData.values;

				const normalizedMessageURIOrigin = new URL(messagePayload.uri).origin;

				const isPayloadContentValid =
					messagePayload.domain === host &&
					messagePayload.address === walletData.address &&
					normalizedMessageURIOrigin === origin;

				if (!isPayloadContentValid) {
					return sendResponse({
						error: 'The message payload content is invalid and cannot be signed',
					});
				}
			}

			const boundWalletKey = await getActiveWalletKey();

			openWindow().then(async (requestWindow) => {
				const signReqId = crypto.randomUUID();

				signReqFinalizers[signReqId] = (result) => {
					sendResponse(result);
				};

				allPopupIds.push(Number(requestWindow.id));

				signReqs.push({
					id: signReqId,
					windowId: Number(requestWindow.id),
					message: String(request.message),
					host,
					secure: isInSecureMode,
					boundWalletKey,
				});

				if (typeof request.timeout === 'number') {
					setTimeout(() => {
						const signReqIndex = signReqs.findIndex((req) => req.id === signReqId);

						if (signReqIndex === -1) {
							return;
						}

						signReqs.splice(signReqIndex, 1);
						delete signReqFinalizers[signReqId];
						sendResponse({ error: 'Timeout exceeded' });
					}, request.timeout);
				}
			});

			break;
		}

		case 'GET_IONIC_SWAP_PROPOSAL_INFO': {
			const hex = request.hex_raw_proposal;

			getSwapProposalInfo(hex)
				.then((data) => {
					sendResponse({ data });
				})
				.catch((error) => {
					console.error('Error getting ionic swap proposal info:', error);
					sendResponse({
						error: 'An error occurred while getting ionic swap proposal info',
					});
				});

			break;
		}

		case 'GET_WHITELIST': {
			getWhiteList()
				.then((data) => {
					sendResponse({ data });
				})
				.catch((error) => {
					console.error('Error getting whitelist:', error);
					sendResponse({ error: 'An error occurred while getting whitelist' });
				});
			break;
		}

		case 'CREATE_ALIAS': {
			try {
				if (!request.alias || request.alias.length < 6) {
					throw new Error('Alias too short');
				}

				const aliasExists = await getAliasDetails(request.alias);

				if (aliasExists.address) {
					throw new Error('Alias already exists');
				}

				// Fresh lookup on purpose: getWalletData() reports an unknown alias as ''.
				const { address } = await getWalletData();
				const ownAlias = await getAliasByAddress(address);

				if (!ownAlias || typeof ownAlias !== 'object' || ownAlias.status === 'OK') {
					throw new Error('Wallet already have an alias');
				}
			} catch {
				return sendResponse({ error: 'Alias already exists or incorrect' });
			}

			PopupRequestsMethods.onRequestCreate('CREATE_ALIAS', request, sendResponse, {
				alias: request.alias,
			});
			break;
		}

		case 'GET_ASSETS_WHITELIST_ADD_REQUESTS': {
			PopupRequestsMethods.getRequestsList('ASSETS_WHITELIST_ADD', sendResponse);
			break;
		}

		case 'ASSETS_WHITELIST_ADD': {
			try {
				const assetToAdd = await getAsset(request.asset_id || '');
				if (!assetToAdd) throw new Error('Failed to fetch asset');
				request.asset_name = assetToAdd.full_name;
			} catch (error) {
				// An Error object does not survive messaging (it arrives as {}), so send its text.
				return sendResponse({
					error: error instanceof Error ? error.message : 'Failed to fetch asset',
				});
			}
			PopupRequestsMethods.onRequestCreate(
				'ASSETS_WHITELIST_ADD',
				request,
				sendResponse,
				request as unknown as PopupRequest,
			);
			break;
		}

		case 'FINALIZE_ASSETS_WHITELIST_ADD_REQUESTS': {
			PopupRequestsMethods.onRequestFinalize(
				'ASSETS_WHITELIST_ADD',
				request,
				sendResponse,
				(req) => addAssetToWhitelist(req?.asset_id as string),
				{
					console: 'Error accepting finalize add asset to whitelist:',
					response: 'An error occurred while finalize add asset to whitelist',
					reqNotFound: 'finalize add asset to whitelist accept request not found',
				},
			);
			break;
		}
		case 'BURN_ASSET':
			if (!isValidAmount(request.burnAmount)) {
				return sendResponse({ error: 'burnAmount must be a positive decimal number' });
			}

			if (
				request.nativeAmount !== undefined &&
				!isValidAmount(request.nativeAmount, { allowZero: true })
			) {
				return sendResponse({
					error: 'nativeAmount must be a string, a finite number, or undefined',
				});
			}

			if (
				request.nativeAmount !== undefined &&
				typeof request.nativeAmount !== 'string' &&
				(typeof request.nativeAmount !== 'number' || !Number.isFinite(request.nativeAmount))
			) {
				return sendResponse({
					error: 'nativeAmount must be a string, a finite number, or undefined',
				});
			}

			// Refuse unknown assets before the approval popup, like transfers and swaps.
			try {
				if (!request.assetId || !(await getAsset(String(request.assetId)))) {
					return sendResponse({ error: 'Unable to fetch asset data' });
				}
			} catch {
				return sendResponse({ error: 'Unable to fetch asset data' });
			}

			PopupRequestsMethods.onRequestCreate('BURN_ASSET', request, sendResponse, {
				method: 'FINALIZE_BURN_ASSET_REQUEST',
				name: 'Burn asset',
				burn: request,
			});
			break;

		case 'GET_BURN_ASSET_REQUESTS':
			PopupRequestsMethods.getRequestsList('BURN_ASSET', sendResponse);
			break;

		case 'FINALIZE_BURN_ASSET_REQUEST':
			PopupRequestsMethods.onRequestFinalize(
				'BURN_ASSET',
				request,
				sendResponse,
				async (req) => {
					const burnReq = req.burn as BurnAssetDataType;
					return burnAsset({
						assetId: burnReq.assetId,
						burnAmount: burnReq.burnAmount,
						nativeAmount: burnReq.nativeAmount,
						pointTxToAddress: burnReq.pointTxToAddress,
						serviceEntries: burnReq.serviceEntries,
					});
				},
				{
					console: 'Burn asset error:',
					response: 'Failed to burn asset',
					reqNotFound: 'Burn asset request not found',
				},
			);
			break;

		default:
			sendResponse({ error: `Unknown method: ${request.method}` });
	}
}
