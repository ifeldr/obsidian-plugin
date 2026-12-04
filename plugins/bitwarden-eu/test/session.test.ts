import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { HttpFn, HttpRequest } from "../src/api";
import { unlockVault } from "../src/session";
import { CipherType } from "../src/vault";
import { draftFromItem, emptyDraft } from "../src/writer";
import { decType2, encType2, encType4, pbkdf2MasterKey, randomSymKey, rsaKeyPair, stretch } from "./fixtures";

const EMAIL = "lorenzo@example.eu";
const PASSWORD = "master password di prova";
const ITER = 2000;

function buildServer() {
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

const urls = { identity: "https://identity.bitwarden.eu", api: "https://api.bitwarden.eu" };
const cred = (over: Partial<{ clientSecret: string; masterPassword: string }> = {}) => ({
	email: EMAIL,
	clientId: "user.abc",
	clientSecret: "secret",
	masterPassword: PASSWORD,
	deviceId: "dev-1",
	deviceName: "Obsidian",
	...over,
});

describe("unlockVault (EU)", () => {
	it("logs in with the API key, syncs and decrypts personal, per-item-key and org items", async () => {
		const { http, requests } = buildServer();
		const res = await unlockVault(http, urls, cred());

		const form = new URLSearchParams(requests[0].body);
		expect(form.get("grant_type")).toBe("client_credentials");
		expect(form.get("scope")).toBe("api");
		expect(form.get("client_id")).toBe("user.abc");

		expect(res.failed).toBe(1); // "Corrotto"
		const byName = Object.fromEntries(res.items.map((i) => [i.name, i]));
		expect(Object.keys(byName).sort()).toEqual(["Banca", "Nota condivisa", "Posta"]);
		expect(byName.Posta).toMatchObject({
			username: "lorenzo",
			password: "pa$$w0rd",
			folder: "Lavoro",
			uris: ["https://mail.example.eu"],
			fields: [{ name: "PIN", value: "1234", hidden: true }],
		});
		expect(byName.Banca.password).toBe("segreta");
		expect(byName["Nota condivisa"].notes).toBe("contenuto");
	});

	it("fails with a clear message on a wrong master password", async () => {
		const { http } = buildServer();
		await expect(unlockVault(http, urls, cred({ masterPassword: "sbagliata" }))).rejects.toThrow(/Master password errata/);
	});

	it("surfaces login errors", async () => {
		const { http } = buildServer();
		await expect(unlockVault(http, urls, cred({ clientSecret: "nope" }))).rejects.toThrow(/invalid_client/);
	});
});

describe("writing to the vault", () => {
	it("creates a login encrypted with the user key, in a new folder", async () => {
		const srv = buildServer();
		const session = await unlockVault(srv.http, urls, cred());
		const folder = await session.createFolder("Nuova");
		expect(decType2(srv.sync.folders.at(-1).name, srv.userKey)).toBe("Nuova");

		const d = emptyDraft();
		Object.assign(d, { name: "Forum", username: "lor", password: "Pw!123", uris: ["https://forum.example.eu"], folderId: folder.id });
		const item = await session.create(d);

		const body = JSON.parse(srv.requests.at(-1)!.body!);
		expect(body.type).toBe(1);
		expect(body.folderId).toBe(folder.id);
		expect(decType2(body.name, srv.userKey)).toBe("Forum");
		expect(decType2(body.login.password, srv.userKey)).toBe("Pw!123");
		expect(decType2(body.login.uris[0].uri, srv.userKey)).toBe("https://forum.example.eu");
		const checksum = createHash("sha256").update("https://forum.example.eu").digest("base64");
		expect(decType2(body.login.uris[0].uriChecksum, srv.userKey)).toBe(checksum);

		expect(item).toMatchObject({ name: "Forum", username: "lor", password: "Pw!123", folder: "Nuova" });
		expect(session.getItem(item.id)).toBeDefined();
	});

	it("creates a secure note", async () => {
		const srv = buildServer();
		const session = await unlockVault(srv.http, urls, cred());
		const d = emptyDraft(CipherType.SecureNote);
		Object.assign(d, { name: "Codici", notes: "riga1\nriga2" });
		const item = await session.create(d);
		const body = JSON.parse(srv.requests.at(-1)!.body!);
		expect(body.secureNote).toEqual({ type: 0 });
		expect(body.login).toBeUndefined();
		expect(item.notes).toBe("riga1\nriga2");
	});

	it("edits an item with its own key: re-encrypts only what changed and keeps the rest", async () => {
		const srv = buildServer();
		const session = await unlockVault(srv.http, urls, cred());
		const id = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
		const before = structuredClone(srv.sync.ciphers[1]);
		const d = draftFromItem(session.getItem(id)!);
		d.password = "nuova-password";
		d.uris = ["https://banca.example.eu"];
		const saved = await session.update(id, d);

		const req = srv.requests.at(-1)!;
		expect(req.method).toBe("PUT");
		const body = JSON.parse(req.body!);
		expect(body.lastKnownRevisionDate).toBe(before.revisionDate);
		expect(body.key).toBe(before.key); // item key kept
		expect(body.name).toBe(before.name); // unchanged field not re-encrypted
		expect(body.login.username).toBe(before.login.username);
		expect(decType2(body.login.password, srv.itemKey)).toBe("nuova-password");
		expect(body.login.passwordRevisionDate).toBeTruthy();
		expect(body.passwordHistory.map((h: { password: string }) => decType2(h.password, srv.itemKey))).toEqual(["segreta", "vecchissima"]);
		expect(body.attachments2).toEqual({ att1: { fileName: before.attachments[0].fileName, key: "2.a|b|c" } });
		expect(decType2(body.login.uris[0].uri, srv.itemKey)).toBe("https://banca.example.eu");

		expect(saved).toMatchObject({ name: "Banca", password: "nuova-password", uris: ["https://banca.example.eu"] });
	});

	it("edits an organization item (PascalCase) with the org key", async () => {
		const srv = buildServer();
		const session = await unlockVault(srv.http, urls, cred());
		const id = "cccccccc-cccc-cccc-cccc-cccccccccccc";
		const d = draftFromItem(session.getItem(id)!);
		d.notes = "aggiornato";
		d.favorite = true;
		await session.update(id, d);
		const body = JSON.parse(srv.requests.at(-1)!.body!);
		expect(body.organizationId).toBe(srv.ORG);
		expect(body.secureNote).toEqual({ type: 0 });
		expect(body.favorite).toBe(true);
		expect(decType2(body.notes, srv.orgKey)).toBe("aggiornato");
		expect(session.getItem(id)!.notes).toBe("aggiornato");
	});

	it("reports a conflict when the item changed elsewhere, and refresh fixes it without the master password", async () => {
		const srv = buildServer();
		const session = await unlockVault(srv.http, urls, cred());
		const id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
		srv.sync.ciphers[0].revisionDate = "2026-12-01T00:00:00.000Z"; // edited on another device
		const d = draftFromItem(session.getItem(id)!);
		d.username = "altro";
		await expect(session.update(id, d)).rejects.toThrow(/out of date/);

		await session.refresh();
		await session.update(id, draftFromItem(session.getItem(id)!));
		expect(srv.requests.filter((r) => r.url.endsWith("/connect/token"))).toHaveLength(1);
	});

	it("moves an item to the trash", async () => {
		const srv = buildServer();
		const session = await unlockVault(srv.http, urls, cred());
		const id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
		await session.trash(id);
		expect(srv.requests.at(-1)!.url).toBe(`https://api.bitwarden.eu/ciphers/${id}/delete`);
		expect(session.getItem(id)).toBeUndefined();
		await session.refresh();
		expect(session.getItem(id)).toBeUndefined();
	});
});
