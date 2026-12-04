/** Turns encrypted Bitwarden data into decrypted, in-memory vault items. */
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
	folderId?: string;
	folder?: string;
	organizationId?: string;
	favorite: boolean;
	username?: string;
	password?: string;
	totp?: string;
	uris: string[];
	notes?: string;
	fields: VaultField[];
	cardNumber?: string;
	cardCode?: string;
}

export interface Folder {
	id: string;
	name: string;
}

/** The keys needed to decrypt and encrypt items. */
export interface Keyring {
	userKey: SymmetricKey;
	orgKeys: Map<string, SymmetricKey>;
}

export interface DecryptResult {
	items: VaultItem[];
	/** Encrypted ciphers as returned by the server, by id: the base for updates. */
	raw: Map<string, unknown>;
	folders: Folder[];
	keyring: Keyring;
	/** Number of items that could not be decrypted (skipped). */
	failed: number;
}

async function dec(value: unknown, key: SymmetricKey): Promise<string | undefined> {
	if (typeof value !== "string" || value === "") return undefined;
	return decryptToString(value, key);
}

export async function buildKeyring(profile: unknown, userKey: SymmetricKey): Promise<Keyring> {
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
				// Org key unavailable (e.g. pending invite): its items are skipped.
			}
		}
	}
	return { userKey, orgKeys };
}

/** The key that encrypts a cipher's fields: its own item key if it has one, else the user or org key. */
export async function cipherKey(raw: unknown, keyring: Keyring): Promise<SymmetricKey> {
	const orgId = pick<string>(raw, "OrganizationId") ?? undefined;
	const base = orgId ? keyring.orgKeys.get(orgId) : keyring.userKey;
	if (!base) throw new Error("Chiave dell'organizzazione non disponibile");
	const itemKey = pick<string>(raw, "Key");
	return itemKey ? SymmetricKey.fromBytes(await decryptSymmetric(itemKey, base)) : base;
}

export async function decryptFolders(rawFolders: unknown[], userKey: SymmetricKey): Promise<Folder[]> {
	const out: Folder[] = [];
	for (const f of rawFolders) {
		const id = pick<string>(f, "Id");
		const name = pick<string>(f, "Name");
		if (!id || !name) continue;
		try {
			out.push({ id, name: await decryptToString(name, userKey) });
		} catch {
			/* ignore undecryptable folder names */
		}
	}
	return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function decryptVault(sync: unknown, userKey: SymmetricKey): Promise<DecryptResult> {
	const keyring = await buildKeyring(pick(sync, "Profile"), userKey);
	const folders = await decryptFolders(pick<unknown[]>(sync, "Folders") ?? [], userKey);

	const items: VaultItem[] = [];
	const raw = new Map<string, unknown>();
	let failed = 0;
	for (const c of pick<unknown[]>(sync, "Ciphers") ?? []) {
		if (pick(c, "DeletedDate")) continue;
		try {
			const item = await decryptCipher(c, keyring, folders);
			if (item) {
				items.push(item);
				raw.set(item.id, c);
			}
		} catch {
			failed++;
		}
	}
	sortItems(items);
	return { items, raw, folders, keyring, failed };
}

export function sortItems(items: VaultItem[]): void {
	items.sort((a, b) => a.name.localeCompare(b.name));
}

export async function decryptCipher(c: unknown, keyring: Keyring, folders: Folder[]): Promise<VaultItem | null> {
	const id = pick<string>(c, "Id");
	const type = pick<number>(c, "Type") as CipherType;
	if (!id) return null;
	const key = await cipherKey(c, keyring);

	const folderId = pick<string>(c, "FolderId") ?? undefined;
	const item: VaultItem = {
		id,
		type,
		name: (await dec(pick(c, "Name"), key)) ?? "(senza nome)",
		folderId,
		folder: folderId ? folders.find((f) => f.id === folderId)?.name : undefined,
		organizationId: pick<string>(c, "OrganizationId") ?? undefined,
		favorite: pick<boolean>(c, "Favorite") ?? false,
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
