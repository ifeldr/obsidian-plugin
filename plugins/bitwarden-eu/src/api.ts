/**
 * Minimal client for the Bitwarden Password Manager API.
 * The HTTP transport is injected so the plugin can use Obsidian's `requestUrl`
 * (no CORS restrictions, works on mobile) and tests can use a fake.
 */
import { KdfConfig, KdfType } from "./crypto";

export interface HttpRequest {
	url: string;
	method: "GET" | "POST" | "PUT";
	headers: Record<string, string>;
	body?: string;
}

export interface HttpResponse {
	status: number;
	json: unknown;
}

export type HttpFn = (req: HttpRequest) => Promise<HttpResponse>;

export interface ServerUrls {
	identity: string;
	api: string;
}

export const EU_SERVER: ServerUrls = {
	identity: "https://identity.bitwarden.eu",
	api: "https://api.bitwarden.eu",
};

export const US_SERVER: ServerUrls = {
	identity: "https://identity.bitwarden.com",
	api: "https://api.bitwarden.com",
};

/** Bitwarden returns PascalCase in some endpoints and camelCase in others: read either. */
export function pick<T = unknown>(obj: unknown, name: string): T | undefined {
	if (!obj || typeof obj !== "object") return undefined;
	const o = obj as Record<string, unknown>;
	const camel = name.charAt(0).toLowerCase() + name.slice(1);
	const pascal = name.charAt(0).toUpperCase() + name.slice(1);
	return (o[camel] ?? o[pascal]) as T | undefined;
}

export class BitwardenApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

export interface TokenResult {
	accessToken: string;
	expiresIn: number;
	encUserKey?: string;
	encPrivateKey?: string;
	kdf?: KdfConfig;
}

// Device type 8 (LinuxDesktop) and client name "cli" are what proven third-party
// clients send; the server rejects unknown client names on some endpoints.
const DEVICE_TYPE = "8";
const CLIENT_HEADERS: Record<string, string> = {
	"Bitwarden-Client-Name": "cli",
	"Bitwarden-Client-Version": "2024.12.0",
	"Device-Type": DEVICE_TYPE,
	Accept: "application/json",
};

function readKdf(src: unknown): KdfConfig | undefined {
	const type = pick<number>(src, "Kdf");
	const iterations = pick<number>(src, "KdfIterations");
	if (type === undefined || iterations === undefined) return undefined;
	return {
		type: type as KdfType,
		iterations,
		memory: pick<number>(src, "KdfMemory") ?? undefined,
		parallelism: pick<number>(src, "KdfParallelism") ?? undefined,
	};
}

function errorMessage(json: unknown, fallback: string): string {
	const model = pick(json, "ErrorModel");
	return (
		pick<string>(model, "Message") ??
		pick<string>(json, "error_description") ??
		pick<string>(json, "Message") ??
		pick<string>(json, "error") ??
		fallback
	);
}

export class BitwardenApi {
	constructor(
		private readonly http: HttpFn,
		private readonly urls: ServerUrls,
	) {}

	/** Log in with the personal API key (client_credentials grant). */
	async loginWithApiKey(clientId: string, clientSecret: string, deviceId: string, deviceName: string): Promise<TokenResult> {
		const form = new URLSearchParams({
			grant_type: "client_credentials",
			scope: "api",
			client_id: clientId.trim(),
			client_secret: clientSecret.trim(),
			deviceType: DEVICE_TYPE,
			deviceIdentifier: deviceId,
			deviceName,
		});
		const res = await this.http({
			url: `${this.urls.identity}/connect/token`,
			method: "POST",
			headers: { ...CLIENT_HEADERS, "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
			body: form.toString(),
		});
		if (res.status !== 200) {
			throw new BitwardenApiError(`Login Bitwarden fallito: ${errorMessage(res.json, `HTTP ${res.status}`)}`, res.status);
		}
		const j = res.json;
		const accessToken = pick<string>(j, "access_token");
		if (!accessToken) throw new BitwardenApiError("Risposta di login senza access_token", res.status);
		return {
			accessToken,
			expiresIn: pick<number>(j, "expires_in") ?? 3600,
			encUserKey: pick<string>(j, "Key"),
			encPrivateKey: pick<string>(j, "PrivateKey"),
			kdf: readKdf(j),
		};
	}

	/** KDF parameters for an account, needed to derive the master key from the master password. */
	async prelogin(email: string): Promise<KdfConfig> {
		const res = await this.http({
			url: `${this.urls.identity}/accounts/prelogin`,
			method: "POST",
			headers: { ...CLIENT_HEADERS, "Content-Type": "application/json" },
			body: JSON.stringify({ email: email.trim().toLowerCase() }),
		});
		if (res.status !== 200) {
			throw new BitwardenApiError(`Prelogin fallito: ${errorMessage(res.json, `HTTP ${res.status}`)}`, res.status);
		}
		const kdf = readKdf(res.json);
		if (!kdf) throw new BitwardenApiError("Risposta prelogin senza parametri KDF", res.status);
		return kdf;
	}

	async sync(accessToken: string): Promise<unknown> {
		const res = await this.http({
			url: `${this.urls.api}/sync?excludeDomains=true`,
			method: "GET",
			headers: { ...CLIENT_HEADERS, Authorization: `Bearer ${accessToken}` },
		});
		if (res.status !== 200) {
			throw new BitwardenApiError(`Sincronizzazione fallita: ${errorMessage(res.json, `HTTP ${res.status}`)}`, res.status);
		}
		return res.json;
	}

	private async send(accessToken: string, method: "POST" | "PUT", path: string, body: unknown, what: string): Promise<unknown> {
		const res = await this.http({
			url: `${this.urls.api}${path}`,
			method,
			headers: { ...CLIENT_HEADERS, Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json; charset=utf-8" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		if (res.status < 200 || res.status >= 300) {
			throw new BitwardenApiError(`${what} fallito: ${errorMessage(res.json, `HTTP ${res.status}`)}`, res.status);
		}
		return res.json;
	}

	/** Create an item in the personal vault. Returns the encrypted cipher as stored by the server. */
	createCipher(accessToken: string, request: unknown): Promise<unknown> {
		return this.send(accessToken, "POST", "/ciphers", request, "Creazione elemento");
	}

	/** Replace an item. The server rejects it if lastKnownRevisionDate is older than its copy. */
	updateCipher(accessToken: string, id: string, request: unknown): Promise<unknown> {
		return this.send(accessToken, "PUT", `/ciphers/${encodeURIComponent(id)}`, request, "Salvataggio elemento");
	}

	/** Move an item to the trash (restorable from the web vault for 30 days). */
	async trashCipher(accessToken: string, id: string): Promise<void> {
		await this.send(accessToken, "PUT", `/ciphers/${encodeURIComponent(id)}/delete`, undefined, "Eliminazione elemento");
	}

	createFolder(accessToken: string, encName: string): Promise<unknown> {
		return this.send(accessToken, "POST", "/folders", { name: encName }, "Creazione cartella");
	}
}
