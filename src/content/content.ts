interface ZanoRequestData {
	method: string;
	listenerID: string;
	timeout?: number | null;
	[key: string]: string | number | boolean | null | undefined;
}
interface DocumentEventMap {
	zano_request: CustomEvent<ZanoRequestData>;
}

interface ZanoResponse {
	error?: string;
	[key: string]: string | number | boolean | null | undefined;
}

// Firefox runs content scripts in an isolated compartment: an object created here and
// handed to the page as CustomEvent.detail is unreadable by page scripts ("Permission
// denied to access property 'then'" when the page's promise resolves with it). cloneInto
// copies it into the page's compartment. Chrome has no cloneInto and needs no copy.
declare function cloneInto<T>(obj: T, target: object, options?: object): T;

function toPage<T>(detail: T): T {
	return typeof cloneInto === 'function' && document.defaultView
		? cloneInto(detail, document.defaultView)
		: detail;
}

async function fetchData(data: ZanoRequestData): Promise<ZanoResponse> {
	return new Promise((resolve, reject) => {
		try {
			chrome.runtime.sendMessage(data, (response: ZanoResponse) => {
				if (chrome.runtime.lastError) {
					reject(chrome.runtime.lastError);
				} else {
					resolve(response);
				}
			});
		} catch (error) {
			reject(error);
		}
	});
}

document.addEventListener('zano_request', async (e: CustomEvent<ZanoRequestData>) => {
	const data = e.detail;

	try {
		const response = await fetchData(data);

		document.dispatchEvent(
			new CustomEvent(`zano_response_${data.listenerID}`, {
				detail: toPage(response),
			}),
		);
	} catch (error) {
		document.dispatchEvent(
			new CustomEvent(`zano_response_${data.listenerID}`, {
				detail: toPage({
					error: error instanceof Error ? error.message : String(error),
				}),
			}),
		);
	}
});
