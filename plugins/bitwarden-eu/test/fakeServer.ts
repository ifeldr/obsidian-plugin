import { expect } from "vitest";
import { HttpFn, HttpRequest } from "../src/api";
import { encType2, encType4, pbkdf2MasterKey, randomSymKey, rsaKeyPair, stretch } from "./fixtures";

export const EMAIL = "lorenzo@example.eu";
export const PASSWORD = "master password di prova";
const ITER = 2000;

export function buildServer() {
	const mk = pbkdf2MasterKey(PASSWORD, EMAIL, ITER);
	const userKey = randomSymKey();
	const rsa = rsaKeyPair();
	const orgKey = randomSymKey();
	const itemKey = randomSymKey();
	const ORG = "11111111-1111-1111-1111-111111111111";

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const sync: Record<string, any> = {
		object: "sync",
		profile: {
			email: EMAIL,
			key: encType2(userKey.raw, stretch(mk)),
			privateKey: encType2(rsa.pkcs8, userKey),
			organizations: [{ id: ORG, key: encType4(orgKey.raw, rsa.publicKey) }],
		},
		folders: [{ id: "f1", name: encType2("Lavoro", userKey) }],
		ciphers: [
			{
				id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
				type: 1,
				revisionDate: "2026-11-01T10:00:00.000Z",
				folderId: "f1",
				organizationId: null,
				name: encType2("Posta", userKey),
				login: {
					username: encType2("lorenzo", userKey),
					password: encType2("pa$$w0rd", userKey),
					totp: encType2("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", userKey),
					uris: [{ uri: encType2("https://mail.example.eu", userKey) }],
				},
				fields: [{ type: 1, name: encType2("PIN", userKey), value: encType2("1234", userKey) }],
			},
			{
				// Per-item key wrapped by the user key (newer Bitwarden items).
				id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
				type: 1,
				revisionDate: "2026-11-02T10:00:00.000Z",
				passwordHistory: [{ password: encType2("vecchissima", itemKey), lastUsedDate: "2025-01-01T00:00:00.000Z" }],
				attachments: [{ id: "att1", fileName: encType2("doc.pdf", itemKey), key: "2.a|b|c", size: "10" }],
				key: encType2(itemKey.raw, userKey),
				name: encType2("Banca", itemKey),
				login: { username: encType2("lg", itemKey), password: encType2("segreta", itemKey) },
			},
			{
				// Organization item, PascalCase like older API responses.
				Id: "cccccccc-cccc-cccc-cccc-cccccccccccc",
				Type: 2,
				RevisionDate: "2026-11-03T10:00:00.000Z",
				SecureNote: { Type: 0 },
				OrganizationId: ORG,
				Name: encType2("Nota condivisa", orgKey),
				Notes: encType2("contenuto", orgKey),
			},
			{
				id: "dddddddd-dddd-dddd-dddd-dddddddddddd",
				type: 1,
				deletedDate: "2026-01-01T00:00:00Z",
				name: encType2("Cestino", userKey),
			},
			{
				id: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
				type: 1,
				name: encType2("Corrotto", randomSymKey()),
			},
		],
	};

	const requests: HttpRequest[] = [];
	const http: HttpFn = async (req) => {
		requests.push(req);
		if (req.url === "https://identity.bitwarden.eu/connect/token") {
			const form = new URLSearchParams(req.body);
			if (form.get("client_secret") !== "secret") return { status: 400, json: { error: "invalid_client" } };
			return {
				status: 200,
				json: { access_token: "tok", expires_in: 3600, Key: sync.profile.key, Kdf: 0, KdfIterations: ITER },
			};
		}
		if (req.url === "https://api.bitwarden.eu/sync?excludeDomains=true") {
			expect(req.headers.Authorization).toBe("Bearer tok");
			return { status: 200, json: structuredClone(sync) };
		}
		const A = "https://api.bitwarden.eu";
		const findIdx = (id: string) => sync.ciphers.findIndex((c: Record<string, unknown>) => (c.id ?? c.Id) === id);
		if (req.method === "POST" && req.url === `${A}/ciphers`) {
			const stored = { ...JSON.parse(req.body!), id: `new-${sync.ciphers.length}`, revisionDate: new Date().toISOString() };
			sync.ciphers.push(stored);
			return { status: 200, json: stored };
		}
		if (req.method === "POST" && req.url === `${A}/folders`) {
			const f = { id: `folder-${sync.folders.length}`, name: JSON.parse(req.body!).name };
			sync.folders.push(f);
			return { status: 200, json: f };
		}
		let m = /\/ciphers\/([^/]+)\/delete$/.exec(req.url);
		if (req.method === "PUT" && m) {
			const i = findIdx(m[1]);
			(sync.ciphers[i] as Record<string, unknown>).deletedDate = new Date().toISOString();
			return { status: 200, json: null };
		}
		m = /\/ciphers\/([^/]+)$/.exec(req.url);
		if (req.method === "PUT" && m) {
			const i = findIdx(m[1]);
			const body = JSON.parse(req.body!);
			const cur = sync.ciphers[i] as Record<string, unknown>;
			const curRev = cur.revisionDate ?? cur.RevisionDate;
			if (body.lastKnownRevisionDate !== curRev) {
				return { status: 400, json: { message: "The cipher you are updating is out of date. Please save your work, sync your vault, and try again." } };
			}
			const stored = { ...body, id: m[1], revisionDate: new Date().toISOString() };
			sync.ciphers[i] = stored;
			return { status: 200, json: stored };
		}
		return { status: 404, json: null };
	};
	return { http, requests, sync, userKey, itemKey, orgKey, ORG };
}

export const urls = { identity: "https://identity.bitwarden.eu", api: "https://api.bitwarden.eu" };
export const cred = (over: Partial<{ clientSecret: string; masterPassword: string }> = {}) => ({
	email: EMAIL,
	clientId: "user.abc",
	clientSecret: "secret",
	masterPassword: PASSWORD,
	deviceId: "dev-1",
	deviceName: "Obsidian",
	...over,
});

