/**
 * Builds Bitwarden-format encrypted data with Node's own crypto module, independently
 * of src/crypto.ts, so the tests check the plugin against a separate implementation.
 */
import * as nc from "node:crypto";

export function pbkdf2MasterKey(password: string, email: string, iterations: number): Buffer {
	return nc.pbkdf2Sync(password, email.trim().toLowerCase(), iterations, 32, "sha256");
}

export function stretch(masterKey: Buffer): { enc: Buffer; mac: Buffer } {
	// HKDF-Expand only (no extract step), one block each.
	const enc = nc.createHmac("sha256", masterKey).update(Buffer.from([...Buffer.from("enc"), 1])).digest();
	const mac = nc.createHmac("sha256", masterKey).update(Buffer.from([...Buffer.from("mac"), 1])).digest();
	return { enc, mac };
}

export function encType2(plain: Buffer | string, key: { enc: Buffer; mac: Buffer }): string {
	const iv = nc.randomBytes(16);
	const c = nc.createCipheriv("aes-256-cbc", key.enc, iv);
	const ct = Buffer.concat([c.update(typeof plain === "string" ? Buffer.from(plain, "utf8") : plain), c.final()]);
	const mac = nc.createHmac("sha256", key.mac).update(Buffer.concat([iv, ct])).digest();
	return `2.${iv.toString("base64")}|${ct.toString("base64")}|${mac.toString("base64")}`;
}

export function randomSymKey(): { enc: Buffer; mac: Buffer; raw: Buffer } {
	const raw = nc.randomBytes(64);
	return { enc: raw.subarray(0, 32), mac: raw.subarray(32), raw };
}

export function rsaKeyPair(): { pkcs8: Buffer; publicKey: nc.KeyObject } {
	const { privateKey, publicKey } = nc.generateKeyPairSync("rsa", { modulusLength: 2048 });
	return { pkcs8: privateKey.export({ type: "pkcs8", format: "der" }) as Buffer, publicKey };
}

export function encType4(plain: Buffer, publicKey: nc.KeyObject): string {
	const ct = nc.publicEncrypt({ key: publicKey, padding: nc.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" }, plain);
	return `4.${ct.toString("base64")}`;
}

export function decType2(enc: string, key: { enc: Buffer; mac: Buffer }): string {
	const [iv, ct, mac] = enc.slice(2).split("|").map((p) => Buffer.from(p, "base64"));
	const expected = nc.createHmac("sha256", key.mac).update(Buffer.concat([iv, ct])).digest();
	if (!enc.startsWith("2.") || !expected.equals(mac)) throw new Error("bad MAC");
	const d = nc.createDecipheriv("aes-256-cbc", key.enc, iv);
	return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}
