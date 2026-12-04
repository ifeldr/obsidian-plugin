/**
 * An unlocked vault: holds the decryption keys, the access token and the decrypted
 * items in memory only, and performs reads and writes against the server.
 */
import { BitwardenApi, BitwardenApiError, HttpFn, ServerUrls, pick } from "./api";
import { SymmetricKey, decryptUserKey, deriveMasterKey, encryptString } from "./crypto";
import { CipherType, DecryptResult, Folder, Keyring, VaultItem, cipherKey, decryptCipher, decryptVault, sortItems } from "./vault";
import { ItemDraft, buildCipherRequest } from "./writer";

export interface Credentials {
	email: string;
	clientId: string;
	clientSecret: string;
	masterPassword: string;
	deviceId: string;
	deviceName: string;
}

export interface Login {
	clientId: string;
	clientSecret: string;
	deviceId: string;
	deviceName: string;
}

export class VaultSession {
	items: VaultItem[];
	folders: Folder[];
	failed: number;
	private raw: Map<string, unknown>;
	private keyring: Keyring;

	constructor(
		private readonly api: BitwardenApi,
		private readonly login: Login,
		private accessToken: string,
		private expiresAt: number,
		data: DecryptResult,
	) {
		this.items = data.items;
		this.folders = data.folders;
		this.failed = data.failed;
		this.raw = data.raw;
		this.keyring = data.keyring;
	}

	/** A valid access token, logging in again with the API key when it is about to expire. */
	private async token(force = false): Promise<string> {
		if (force || Date.now() > this.expiresAt - 60_000) {
			const t = await this.api.loginWithApiKey(this.login.clientId, this.login.clientSecret, this.login.deviceId, this.login.deviceName);
			this.accessToken = t.accessToken;
			this.expiresAt = Date.now() + t.expiresIn * 1000;
		}
		return this.accessToken;
	}

	private async withToken<T>(fn: (token: string) => Promise<T>): Promise<T> {
		try {
			return await fn(await this.token());
		} catch (e) {
			if (e instanceof BitwardenApiError && e.status === 401) return fn(await this.token(true));
			throw e;
		}
	}

	getItem(id: string): VaultItem | undefined {
		return this.items.find((i) => i.id === id);
	}

	/** Download the vault again; the keys are already in memory, so no master password is needed. */
	async refresh(): Promise<void> {
		const sync = await this.withToken((t) => this.api.sync(t));
		const data = await decryptVault(sync, this.keyring.userKey);
		this.items = data.items;
		this.folders = data.folders;
		this.failed = data.failed;
		this.raw = data.raw;
		this.keyring = data.keyring;
	}

	private async store(raw: unknown): Promise<VaultItem> {
		const item = await decryptCipher(raw, this.keyring, this.folders);
		if (!item) throw new Error("Risposta del server non valida");
		this.raw.set(item.id, raw);
		this.items = this.items.filter((i) => i.id !== item.id);
		this.items.push(item);
		sortItems(this.items);
		return item;
	}

	async create(draft: ItemDraft): Promise<VaultItem> {
		if (draft.type !== CipherType.Login && draft.type !== CipherType.SecureNote) {
			throw new Error("Si possono creare solo login e note sicure");
		}
		const req = await buildCipherRequest(null, null, draft, this.keyring.userKey);
		return this.store(await this.withToken((t) => this.api.createCipher(t, req)));
	}

	async update(id: string, draft: ItemDraft): Promise<VaultItem> {
		const raw = this.raw.get(id);
		const current = this.getItem(id);
		if (!raw || !current) throw new Error("Elemento non trovato: sincronizza il vault");
		const key = await cipherKey(raw, this.keyring);
		const req = await buildCipherRequest(raw, current, draft, key);
		return this.store(await this.withToken((t) => this.api.updateCipher(t, id, req)));
	}

	async trash(id: string): Promise<void> {
		await this.withToken((t) => this.api.trashCipher(t, id));
		this.raw.delete(id);
		this.items = this.items.filter((i) => i.id !== id);
	}

	async createFolder(name: string): Promise<Folder> {
		const enc = await encryptString(name, this.keyring.userKey);
		const res = await this.withToken((t) => this.api.createFolder(t, enc));
		const id = pick<string>(res, "Id");
		if (!id) throw new Error("Risposta del server non valida");
		const folder = { id, name };
		this.folders = [...this.folders, folder].sort((a, b) => a.name.localeCompare(b.name));
		return folder;
	}

	/** Everything needed to resume this session in another process (see resumeVault). Secret: store only encrypted. */
	exportState(): SessionState {
		const k = this.keyring.userKey;
		return {
			...this.login,
			userKey: Array.from(k.macKey ? new Uint8Array([...k.encKey, ...k.macKey]) : k.encKey),
			accessToken: this.accessToken,
			expiresAt: this.expiresAt,
		};
	}

	/** Best-effort wipe of key material. */
	close(): void {
		this.keyring.userKey.encKey.fill(0);
		this.keyring.userKey.macKey?.fill(0);
		for (const k of this.keyring.orgKeys.values()) {
			k.encKey.fill(0);
			k.macKey?.fill(0);
		}
		this.items = [];
		this.raw.clear();
		this.accessToken = "";
		this.login.clientSecret = "";
	}
}

export async function unlockVault(http: HttpFn, urls: ServerUrls, cred: Credentials): Promise<VaultSession> {
	const api = new BitwardenApi(http, urls);
	const token = await api.loginWithApiKey(cred.clientId, cred.clientSecret, cred.deviceId, cred.deviceName);
	const kdf = token.kdf ?? (await api.prelogin(cred.email));
	const sync = await api.sync(token.accessToken);

	const encUserKey = token.encUserKey ?? pick<string>(pick(sync, "Profile"), "Key");
	if (!encUserKey) throw new Error("Il server non ha restituito la chiave del vault");

	const masterKey = await deriveMasterKey(cred.masterPassword, cred.email, kdf);
	const userKey = await decryptUserKey(encUserKey, masterKey);
	masterKey.fill(0);
	const data = await decryptVault(sync, userKey);
	return new VaultSession(
		api,
		{ clientId: cred.clientId, clientSecret: cred.clientSecret, deviceId: cred.deviceId, deviceName: cred.deviceName },
		token.accessToken,
		Date.now() + token.expiresIn * 1000,
		data,
	);
}

export interface SessionState extends Login {
	userKey: number[];
	accessToken: string;
	expiresAt: number;
}

/** Resume an unlocked session from exportState(): syncs again, no master password needed. */
export async function resumeVault(http: HttpFn, urls: ServerUrls, state: SessionState): Promise<VaultSession> {
	const api = new BitwardenApi(http, urls);
	let { accessToken, expiresAt } = state;
	const login = async () => {
		const t = await api.loginWithApiKey(state.clientId, state.clientSecret, state.deviceId, state.deviceName);
		accessToken = t.accessToken;
		expiresAt = Date.now() + t.expiresIn * 1000;
	};
	if (Date.now() > expiresAt - 60_000) await login();
	let sync: unknown;
	try {
		sync = await api.sync(accessToken);
	} catch (e) {
		if (!(e instanceof BitwardenApiError && e.status === 401)) throw e;
		await login();
		sync = await api.sync(accessToken);
	}
	const data = await decryptVault(sync, SymmetricKey.fromBytes(new Uint8Array(state.userKey)));
	const { clientId, clientSecret, deviceId, deviceName } = state;
	return new VaultSession(api, { clientId, clientSecret, deviceId, deviceName }, accessToken, expiresAt, data);
}
