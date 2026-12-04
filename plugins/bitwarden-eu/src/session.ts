/** Unlock flow: API-key login, master-key derivation, sync and decryption. Keeps the vault in memory only. */
import { BitwardenApi, HttpFn, ServerUrls, pick } from "./api";
import { decryptUserKey, deriveMasterKey } from "./crypto";
import { VaultItem, decryptVault } from "./vault";

export interface Credentials {
	email: string;
	clientId: string;
	clientSecret: string;
	masterPassword: string;
	deviceId: string;
	deviceName: string;
}

export interface UnlockResult {
	items: VaultItem[];
	failed: number;
}

export async function unlockVault(http: HttpFn, urls: ServerUrls, cred: Credentials): Promise<UnlockResult> {
	const api = new BitwardenApi(http, urls);
	const token = await api.loginWithApiKey(cred.clientId, cred.clientSecret, cred.deviceId, cred.deviceName);
	const kdf = token.kdf ?? (await api.prelogin(cred.email));
	const sync = await api.sync(token.accessToken);

	const encUserKey = token.encUserKey ?? pick<string>(pick(sync, "Profile"), "Key");
	if (!encUserKey) throw new Error("Il server non ha restituito la chiave del vault");

	const masterKey = await deriveMasterKey(cred.masterPassword, cred.email, kdf);
	const userKey = await decryptUserKey(encUserKey, masterKey);
	masterKey.fill(0);
	return decryptVault(sync, userKey);
}
