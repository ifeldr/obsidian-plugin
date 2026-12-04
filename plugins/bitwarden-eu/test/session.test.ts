import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { unlockVault } from "../src/session";
import { CipherType } from "../src/vault";
import { draftFromItem, emptyDraft } from "../src/writer";
import { decType2 } from "./fixtures";
import { buildServer, cred, urls } from "./fakeServer";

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
