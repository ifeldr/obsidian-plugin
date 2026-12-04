/**
 * Builds the encrypted request bodies for creating and editing items.
 *
 * Edits start from the encrypted cipher the server sent and only re-encrypt the
 * fields that changed, so everything the plugin does not edit (cards, identities,
 * passkeys, attachments, custom fields, password history...) is sent back unchanged.
 */
import { SymmetricKey, bytesToB64, encryptString, sha256, utf8 } from "./crypto";
import { CipherType, VaultItem } from "./vault";

export interface ItemDraft {
	type: CipherType;
	name: string;
	folderId: string | null;
	favorite: boolean;
	notes: string;
	/** Login items only. */
	username: string;
	password: string;
	totp: string;
	uris: string[];
}

export function draftFromItem(item: VaultItem): ItemDraft {
	const isLogin = item.type === CipherType.Login;
	return {
		type: item.type,
		name: item.name,
		folderId: item.folderId ?? null,
		favorite: item.favorite,
		notes: item.notes ?? "",
		username: isLogin ? (item.username ?? "") : "",
		password: isLogin ? (item.password ?? "") : "",
		totp: isLogin ? (item.totp ?? "") : "",
		uris: isLogin ? [...item.uris] : [],
	};
}

export function emptyDraft(type: CipherType.Login | CipherType.SecureNote = CipherType.Login): ItemDraft {
	return { type, name: "", folderId: null, favorite: false, notes: "", username: "", password: "", totp: "", uris: [] };
}

type Json = Record<string, unknown>;

/** Bitwarden may answer in PascalCase; requests are camelCase. */
export function camelize(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(camelize);
	if (v && typeof v === "object") {
		const out: Json = {};
		for (const [k, val] of Object.entries(v as Json)) out[k.charAt(0).toLowerCase() + k.slice(1)] = camelize(val);
		return out;
	}
	return v;
}

const encOrNull = async (s: string, key: SymmetricKey): Promise<string | null> => (s === "" ? null : encryptString(s, key));

async function encUris(uris: string[], previous: unknown[], key: SymmetricKey): Promise<Json[] | null> {
	if (uris.length === 0) return null;
	const out: Json[] = [];
	for (let i = 0; i < uris.length; i++) {
		const prev = (previous[i] ?? {}) as Json;
		out.push({
			uri: await encryptString(uris[i], key),
			// Clients store an encrypted SHA-256 of the URI so tampering can be detected.
			uriChecksum: await encryptString(bytesToB64(await sha256(utf8(uris[i]))), key),
			match: prev.match ?? null,
		});
	}
	return out;
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * @param raw     the encrypted cipher from the server, or null to create a new item
 * @param current the decrypted version of `raw` (what the user started editing from)
 * @param key     the key that encrypts this cipher's fields
 */
export async function buildCipherRequest(
	raw: unknown | null,
	current: VaultItem | null,
	draft: ItemDraft,
	key: SymmetricKey,
	now: Date = new Date(),
): Promise<Json> {
	const nowIso = now.toISOString();
	const name = draft.name.trim() || "(senza nome)";

	if (!raw || !current) {
		const req: Json = {
			type: draft.type,
			organizationId: null,
			folderId: draft.folderId,
			favorite: draft.favorite,
			reprompt: 0,
			name: await encryptString(name, key),
			notes: await encOrNull(draft.notes, key),
			fields: null,
			passwordHistory: null,
		};
		if (draft.type === CipherType.Login) {
			req.login = {
				username: await encOrNull(draft.username, key),
				password: await encOrNull(draft.password, key),
				passwordRevisionDate: null,
				totp: await encOrNull(draft.totp, key),
				uris: await encUris(draft.uris, [], key),
			};
		} else {
			req.secureNote = { type: 0 };
		}
		return req;
	}

	const r = camelize(raw) as Json;
	const req: Json = {
		type: r.type,
		organizationId: r.organizationId ?? null,
		folderId: draft.folderId,
		favorite: draft.favorite,
		reprompt: r.reprompt ?? 0,
		key: r.key ?? null,
		name: name === current.name ? r.name : await encryptString(name, key),
		notes: draft.notes === (current.notes ?? "") ? (r.notes ?? null) : await encOrNull(draft.notes, key),
		fields: r.fields ?? null,
		passwordHistory: r.passwordHistory ?? null,
		attachments2: attachments2(r.attachments),
		login: r.login ?? null,
		card: r.card ?? null,
		identity: r.identity ?? null,
		secureNote: r.secureNote ?? null,
		sshKey: r.sshKey ?? null,
		lastKnownRevisionDate: r.revisionDate ?? null,
	};

	if (current.type === CipherType.Login) {
		const login = { ...((r.login as Json | null) ?? {}) };
		delete login.uri; // legacy single-URI field, superseded by uris
		if (draft.username !== (current.username ?? "")) login.username = await encOrNull(draft.username, key);
		if (draft.totp !== (current.totp ?? "")) login.totp = await encOrNull(draft.totp, key);
		if (draft.password !== (current.password ?? "")) {
			if (current.password && login.password) {
				const history = ((r.passwordHistory as Json[] | null) ?? []).slice();
				history.unshift({ password: login.password, lastUsedDate: nowIso });
				req.passwordHistory = history.slice(0, 5);
			}
			login.password = await encOrNull(draft.password, key);
			login.passwordRevisionDate = nowIso;
		}
		if (!sameList(draft.uris, current.uris)) {
			login.uris = await encUris(draft.uris, (login.uris as unknown[] | null) ?? [], key);
		}
		req.login = login;
	}
	return req;
}

/** Existing attachments must be echoed back by id so the server keeps their metadata. */
function attachments2(attachments: unknown): Json | null {
	if (!Array.isArray(attachments) || attachments.length === 0) return null;
	const out: Json = {};
	for (const a of attachments as Json[]) {
		if (typeof a.id === "string") out[a.id] = { fileName: a.fileName, key: a.key ?? null };
	}
	return out;
}

const PW_SETS = {
	lower: "abcdefghijkmnopqrstuvwxyz",
	upper: "ABCDEFGHJKLMNPQRSTUVWXYZ",
	digits: "23456789",
	symbols: "!@#$%^&*-_=+?",
};

function randomIndex(n: number): number {
	// Rejection sampling avoids modulo bias.
	const limit = Math.floor(0x100000000 / n) * n;
	const buf = new Uint32Array(1);
	for (;;) {
		globalThis.crypto.getRandomValues(buf);
		if (buf[0] < limit) return buf[0] % n;
	}
}

/** Random password with at least one character from each set. */
export function generatePassword(length = 20, symbols = true): string {
	const sets = [PW_SETS.lower, PW_SETS.upper, PW_SETS.digits, ...(symbols ? [PW_SETS.symbols] : [])];
	const all = sets.join("");
	const chars = sets.map((s) => s[randomIndex(s.length)]);
	while (chars.length < Math.max(length, sets.length)) chars.push(all[randomIndex(all.length)]);
	for (let i = chars.length - 1; i > 0; i--) {
		const j = randomIndex(i + 1);
		[chars[i], chars[j]] = [chars[j], chars[i]];
	}
	return chars.join("");
}
