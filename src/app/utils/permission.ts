import { getWalletData } from '../../background/wallet';
import { METHOD_EXTRA_PERMISSIONS, PUBLIC_METHODS } from '../../constants';
import { PermissionType, RequestType, SendResponse } from '../../types';
import { isExtensionFrontend, normalizeOrigin } from './utils';
import { RequestResponse } from '../../types';

// Grants made from private (incognito) windows are kept apart from normal ones, so a site
// approved privately is not approved in normal windows and the other way round. They are
// cleared when the last private window closes, on browser start and on install/update.
export const PERMISSIONS_STORAGE_KEY = 'permissions';
export const PRIVATE_PERMISSIONS_STORAGE_KEY = 'privatePermissions';
export type PermissionStoreKey =
	| typeof PERMISSIONS_STORAGE_KEY
	| typeof PRIVATE_PERMISSIONS_STORAGE_KEY;

export function permissionStoreKeyFor(sender: chrome.runtime.MessageSender): PermissionStoreKey {
	return sender.tab?.incognito ? PRIVATE_PERMISSIONS_STORAGE_KEY : PERMISSIONS_STORAGE_KEY;
}

export async function getPermissions(
	origin: string,
	address: string,
	storeKey: PermissionStoreKey = PERMISSIONS_STORAGE_KEY,
): Promise<PermissionType[]> {
	const stored = await chrome.storage.local.get(storeKey);
	const map = stored[storeKey] || {};

	return (map?.[origin]?.[address] || []).map((p: { type: PermissionType }) => p.type);
}

export function hasPermission(userPerms: PermissionType[], required: PermissionType) {
	return userPerms.includes(required);
}

export async function permissionMiddleware(
	request: RequestType,
	sender: chrome.runtime.MessageSender,
	sendResponse: SendResponse,
	requestAccess: (requiredPermissions: PermissionType[]) => Promise<RequestResponse>,
): Promise<boolean> {
	const isFromExtensionFrontend = isExtensionFrontend(sender);

	if (PUBLIC_METHODS.includes(request.method) || isFromExtensionFrontend) return true;

	if (!sender.origin && !sender.url) {
		sendResponse({ error: 'Unknown origin' });
		return false;
	}

	const origin = normalizeOrigin(sender.origin || new URL(sender.url!).origin);

	const wallet = await getWalletData();
	const { address } = wallet;

	const perms = await getPermissions(origin, address, permissionStoreKeyFor(sender));

	const requiredPermissions: PermissionType[] = [
		'general',
		...((METHOD_EXTRA_PERMISSIONS[request.method] ?? []) as PermissionType[]),
	];

	const ok = requiredPermissions.every((permission) => hasPermission(perms, permission));

	if (ok) {
		return true;
	}

	const requestPermissionsResponse = await requestAccess(requiredPermissions);

	if (!requestPermissionsResponse?.success) {
		const errorMessage = requestPermissionsResponse?.error;

		sendResponse({ error: errorMessage });
		return false;
	}

	return true;
}
