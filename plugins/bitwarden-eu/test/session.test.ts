import { describe, expect, it } from "vitest";
import { HttpFn, HttpRequest } from "../src/api";
import { unlockVault } from "../src/session";
import { encType2, encType4, pbkdf2MasterKey, randomSymKey, rsaKeyPair, stretch } from "./fixtures";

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

	const sync = {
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
				key: encType2(itemKey.raw, userKey),
				name: encType2("Banca", itemKey),
				login: { username: encType2("lg", itemKey), password: encType2("segreta", itemKey) },
			},
			{
				// Organization item, PascalCase like older API responses.
				Id: "cccccccc-cccc-cccc-cccc-cccccccccccc",
				Type: 2,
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
			return { status: 200, json: sync };
		}
		return { status: 404, json: null };
	};
	return { http, requests };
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
