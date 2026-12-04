import { describe, expect, it } from "vitest";
import * as nc from "node:crypto";
import { argon2id } from "hash-wasm";
import {
	KdfType,
	SymmetricKey,
	decryptToString,
	decryptUserKey,
	deriveMasterKey,
	parseEncString,
	stretchMasterKey,
} from "../src/crypto";
import { encType2, pbkdf2MasterKey, randomSymKey, stretch } from "./fixtures";

describe("deriveMasterKey", () => {
	it("PBKDF2 matches Node's pbkdf2 with the lowercased email as salt", async () => {
		const mk = await deriveMasterKey("correct horse", "  User@Example.EU ", { type: KdfType.PBKDF2_SHA256, iterations: 5000 });
		expect(Buffer.from(mk).equals(pbkdf2MasterKey("correct horse", "user@example.eu", 5000))).toBe(true);
	});

	it("Argon2id uses SHA-256(email) as salt and memory in MiB", async () => {
		const kdf = { type: KdfType.Argon2id, iterations: 2, memory: 16, parallelism: 1 };
		const mk = await deriveMasterKey("pw", " A@B.eu", kdf);
		const expected = await argon2id({
			password: "pw",
			salt: nc.createHash("sha256").update("a@b.eu").digest(),
			iterations: 2,
			memorySize: 16 * 1024,
			parallelism: 1,
			hashLength: 32,
			outputType: "binary",
		});
		expect(Buffer.from(mk).equals(Buffer.from(expected))).toBe(true);
	});
});

describe("stretchMasterKey", () => {
	it("matches HKDF-Expand with info enc/mac", async () => {
		const mk = nc.randomBytes(32);
		const s = await stretchMasterKey(mk);
		const ref = stretch(mk);
		expect(Buffer.from(s.encKey).equals(ref.enc)).toBe(true);
		expect(Buffer.from(s.macKey!).equals(ref.mac)).toBe(true);
	});

	it("uses the one-block HKDF-Expand construction", async () => {
		// Cross-check against Node hkdf with the PRK given directly is not possible (it always extracts),
		// so verify the one-block construction explicitly: T(1) = HMAC(PRK, info || 0x01).
		const mk = Buffer.alloc(32, 7);
		const s = await stretchMasterKey(mk);
		const t1 = nc.createHmac("sha256", mk).update(Buffer.concat([Buffer.from("enc"), Buffer.from([1])])).digest();
		expect(Buffer.from(s.encKey).equals(t1)).toBe(true);
	});
});

describe("EncString", () => {
	it("parses type 2", () => {
		const k = randomSymKey();
		const e = parseEncString(encType2("ciao", k));
		expect(e.type).toBe(2);
		expect(e.iv?.length).toBe(16);
		expect(e.mac?.length).toBe(32);
	});

	it("decrypts type 2 and rejects a wrong MAC key", async () => {
		const k = randomSymKey();
		const enc = encType2("segreto àèìòù 🔑", k);
		expect(await decryptToString(enc, SymmetricKey.fromBytes(k.raw))).toBe("segreto àèìòù 🔑");
		const other = randomSymKey();
		await expect(decryptToString(enc, SymmetricKey.fromBytes(other.raw))).rejects.toThrow(/MAC/);
	});
});

describe("decryptUserKey", () => {
	it("unwraps the user key with the stretched master key", async () => {
		const mk = pbkdf2MasterKey("pw", "me@example.eu", 1000);
		const userKey = randomSymKey();
		const enc = encType2(userKey.raw, stretch(mk));
		const k = await decryptUserKey(enc, new Uint8Array(mk));
		expect(Buffer.from(k.encKey).equals(userKey.enc)).toBe(true);
		expect(Buffer.from(k.macKey!).equals(userKey.mac)).toBe(true);
	});

	it("reports a wrong master password clearly", async () => {
		const enc = encType2(randomSymKey().raw, stretch(pbkdf2MasterKey("pw", "me@example.eu", 1000)));
		await expect(decryptUserKey(enc, new Uint8Array(pbkdf2MasterKey("wrong", "me@example.eu", 1000)))).rejects.toThrow(
			/Master password errata/,
		);
	});
});
