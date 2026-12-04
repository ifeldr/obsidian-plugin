/** Turns an encrypted /sync response into decrypted, in-memory vault items. */
import { pick } from "./api";
import { SymmetricKey, decryptRsa, decryptSymmetric, decryptToString } from "./crypto";

export enum CipherType {
	Login = 1,
	SecureNote = 2,
	Card = 3,
	Identity = 4,
	SshKey = 5,
}

export interface VaultField {
	name: string;
	value: string;
	hidden: boolean;
}

export interface VaultItem {
	id: string;
	type: CipherType;
	name: string;
	folder?: string;
	organizationId?: string;
	username?: string;
	password?: string;
	totp?: string;
	uris: string[];
	notes?: string;
	fields: VaultField[];
	cardNumber?: string;
	cardCode?: string;
}

export interface DecryptResult {
	items: VaultItem[];
	/** Number of items that could not be decrypted (skipped). */
	failed: number;
}

async function dec(value: unknown, key: SymmetricKey): Promise<string | undefined> {
	if (typeof value !== "string" || value === "") return undefined;
	return decryptToString(value, key);
}

export async function decryptVault(sync: unknown, userKey: SymmetricKey): Promise<DecryptResult> {
	const profile = pick(sync, "Profile");

	// Organization keys are RSA-encrypted with the account's private key.
	const orgKeys = new Map<string, SymmetricKey>();
	const orgs = pick<unknown[]>(profile, "Organizations") ?? [];
	const encPrivateKey = pick<string>(profile, "PrivateKey");
	if (orgs.length > 0 && encPrivateKey) {
		const pkcs8 = await decryptSymmetric(encPrivateKey, userKey);
		for (const org of orgs) {
			const id = pick<string>(org, "Id");
			const encKey = pick<string>(org, "Key");
			if (!id || !encKey) continue;
			try {
				orgKeys.set(id, SymmetricKey.fromBytes(await decryptRsa(encKey, pkcs8)));
			} catch {
				// Org key unavailable (e.g. pending invite): its items are skipped below.
			}
		}
	}

	const folders = new Map<string, string>();
	for (const f of pick<unknown[]>(sync, "Folders") ?? []) {
		const id = pick<string>(f, "Id");
		const name = pick<string>(f, "Name");
		if (!id || !name) continue;
		try {
			folders.set(id, await decryptToString(name, userKey));
		} catch {
			/* ignore undecryptable folder names */
		}
	}

	const items: VaultItem[] = [];
	let failed = 0;
	for (const c of pick<unknown[]>(sync, "Ciphers") ?? []) {
		if (pick(c, "DeletedDate")) continue;
		try {
			const item = await decryptCipher(c, userKey, orgKeys, folders);
			if (item) items.push(item);
		} catch {
			failed++;
		}
	}
	items.sort((a, b) => a.name.localeCompare(b.name));
	return { items, failed };
}

async function decryptCipher(
	c: unknown,
	userKey: SymmetricKey,
	orgKeys: Map<string, SymmetricKey>,
	folders: Map<string, string>,
): Promise<VaultItem | null> {
	const id = pick<string>(c, "Id");
	const type = pick<number>(c, "Type") as CipherType;
	if (!id) return null;
	const orgId = pick<string>(c, "OrganizationId") ?? undefined;
	let key = orgId ? orgKeys.get(orgId) : userKey;
	if (!key) throw new Error("Chiave dell'organizzazione non disponibile");
	// Newer items carry their own key, wrapped by the user/org key.
	const itemKey = pick<string>(c, "Key");
	if (itemKey) key = SymmetricKey.fromBytes(await decryptSymmetric(itemKey, key));

	const folderId = pick<string>(c, "FolderId");
	const item: VaultItem = {
		id,
		type,
		name: (await dec(pick(c, "Name"), key)) ?? "(senza nome)",
		folder: folderId ? folders.get(folderId) : undefined,
		organizationId: orgId,
		uris: [],
		notes: await dec(pick(c, "Notes"), key),
		fields: [],
	};

	const login = pick(c, "Login");
	if (login) {
		item.username = await dec(pick(login, "Username"), key);
		item.password = await dec(pick(login, "Password"), key);
		item.totp = await dec(pick(login, "Totp"), key);
		for (const u of pick<unknown[]>(login, "Uris") ?? []) {
			const uri = await dec(pick(u, "Uri"), key);
			if (uri) item.uris.push(uri);
		}
	}
	const card = pick(c, "Card");
	if (card) {
		item.cardNumber = await dec(pick(card, "Number"), key);
		item.cardCode = await dec(pick(card, "Code"), key);
		item.username = await dec(pick(card, "CardholderName"), key);
	}
	for (const f of pick<unknown[]>(c, "Fields") ?? []) {
		const name = await dec(pick(f, "Name"), key);
		const value = await dec(pick(f, "Value"), key);
		if (name === undefined && value === undefined) continue;
		// Field type 1 = hidden
		item.fields.push({ name: name ?? "", value: value ?? "", hidden: pick<number>(f, "Type") === 1 });
	}
	return item;
}
