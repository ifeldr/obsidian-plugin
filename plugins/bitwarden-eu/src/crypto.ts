/**
 * Bitwarden client-side cryptography, implemented with WebCrypto so it runs on
 * desktop and mobile Obsidian alike. Nothing here talks to the network.
 *
 * Key hierarchy (see https://bitwarden.com/help/bitwarden-security-white-paper/):
 *   master password + email --KDF--> master key --HKDF-expand--> stretched key (enc+mac)
 *   stretched key decrypts the account's "user key" (64 bytes: enc+mac)
 *   user key decrypts the account's RSA private key and personal ciphers
 *   RSA private key decrypts each organization key, which decrypts that org's ciphers
 *   a cipher may carry its own per-item key, encrypted with the user/org key
 */
import { argon2id } from "hash-wasm";

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export enum KdfType {
	PBKDF2_SHA256 = 0,
	Argon2id = 1,
}

export interface KdfConfig {
	type: KdfType;
	iterations: number;
	/** Argon2id only, in MiB. */
	memory?: number;
	/** Argon2id only. */
	parallelism?: number;
}

export function b64ToBytes(b64: string): Uint8Array {
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

export function bytesToB64(bytes: Uint8Array): string {
	let bin = "";
	for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
	return btoa(bin);
}

export function utf8(s: string): Uint8Array {
	return encoder.encode(s);
}

export function fromUtf8(b: Uint8Array): string {
	return decoder.decode(b);
}

function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

/** Copy into a standalone ArrayBuffer (a Node Buffer's .buffer may be a shared pool). */
function buf(b: Uint8Array): ArrayBuffer {
	return new Uint8Array(b).buffer as ArrayBuffer;
}

export async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	const k = await subtle().importKey("raw", buf(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return new Uint8Array(await subtle().sign("HMAC", k, buf(data)));
}

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await subtle().digest("SHA-256", buf(data)));
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

/** A 256-bit AES key plus an optional 256-bit HMAC key. */
export class SymmetricKey {
	constructor(
		readonly encKey: Uint8Array,
		readonly macKey: Uint8Array | null,
	) {}

	static fromBytes(bytes: Uint8Array): SymmetricKey {
		if (bytes.length === 64) return new SymmetricKey(bytes.slice(0, 32), bytes.slice(32, 64));
		if (bytes.length === 32) return new SymmetricKey(bytes.slice(), null);
		throw new Error(`Lunghezza chiave non supportata: ${bytes.length} byte`);
	}
}

export async function deriveMasterKey(password: string, email: string, kdf: KdfConfig): Promise<Uint8Array> {
	const salt = email.trim().toLowerCase();
	if (kdf.type === KdfType.PBKDF2_SHA256) {
		const base = await subtle().importKey("raw", buf(utf8(password)), "PBKDF2", false, ["deriveBits"]);
		const bits = await subtle().deriveBits(
			{ name: "PBKDF2", hash: "SHA-256", salt: buf(utf8(salt)), iterations: kdf.iterations },
			base,
			256,
		);
		return new Uint8Array(bits);
	}
	if (kdf.type === KdfType.Argon2id) {
		if (!kdf.memory || !kdf.parallelism) throw new Error("Parametri Argon2id mancanti");
		return argon2id({
			password: utf8(password),
			salt: await sha256(utf8(salt)),
			iterations: kdf.iterations,
			memorySize: kdf.memory * 1024, // MiB -> KiB
			parallelism: kdf.parallelism,
			hashLength: 32,
			outputType: "binary",
		});
	}
	throw new Error(`Tipo KDF sconosciuto: ${String(kdf.type)}`);
}

/** HKDF-Expand (RFC 5869) with SHA-256, for outputs up to 32 bytes (one block), as Bitwarden uses it. */
export async function hkdfExpand32(prk: Uint8Array, info: string): Promise<Uint8Array> {
	return hmacSha256(prk, concat(utf8(info), new Uint8Array([1])));
}

export async function stretchMasterKey(masterKey: Uint8Array): Promise<SymmetricKey> {
	return new SymmetricKey(await hkdfExpand32(masterKey, "enc"), await hkdfExpand32(masterKey, "mac"));
}

export interface EncString {
	type: number;
	iv?: Uint8Array;
	data: Uint8Array;
	mac?: Uint8Array;
}

export function parseEncString(s: string): EncString {
	const dot = s.indexOf(".");
	if (dot < 1) throw new Error("EncString non valida");
	const type = Number(s.slice(0, dot));
	const parts = s.slice(dot + 1).split("|").map(b64ToBytes);
	switch (type) {
		case 0: // AesCbc256_B64
			return { type, iv: parts[0], data: parts[1] };
		case 2: // AesCbc256_HmacSha256_B64
			if (parts.length !== 3) throw new Error("EncString di tipo 2 malformata");
			return { type, iv: parts[0], data: parts[1], mac: parts[2] };
		case 3: // Rsa2048_OaepSha256_B64
		case 4: // Rsa2048_OaepSha1_B64
			return { type, data: parts[0] };
		case 5: // Rsa2048_OaepSha256_HmacSha256_B64 (deprecated)
		case 6: // Rsa2048_OaepSha1_HmacSha256_B64 (deprecated)
			return { type, data: parts[0], mac: parts[1] };
		default:
			throw new Error(`Tipo EncString non supportato: ${type}`);
	}
}

export async function decryptSymmetric(enc: string | EncString, key: SymmetricKey): Promise<Uint8Array> {
	const e = typeof enc === "string" ? parseEncString(enc) : enc;
	if (e.type !== 0 && e.type !== 2) throw new Error(`EncString di tipo ${e.type} non è simmetrica`);
	if (!e.iv) throw new Error("IV mancante");
	if (e.type === 2) {
		if (!key.macKey || !e.mac) throw new Error("MAC mancante");
		const mac = await hmacSha256(key.macKey, concat(e.iv, e.data));
		if (!constantTimeEqual(mac, e.mac)) throw new Error("MAC non valido: chiave o dati errati");
	}
	const k = await subtle().importKey("raw", buf(key.encKey), { name: "AES-CBC" }, false, ["decrypt"]);
	return new Uint8Array(await subtle().decrypt({ name: "AES-CBC", iv: buf(e.iv) }, k, buf(e.data)));
}

export async function decryptToString(enc: string, key: SymmetricKey): Promise<string> {
	return fromUtf8(await decryptSymmetric(enc, key));
}

export async function importRsaPrivateKey(pkcs8: Uint8Array, hash: "SHA-1" | "SHA-256"): Promise<CryptoKey> {
	return subtle().importKey("pkcs8", buf(pkcs8), { name: "RSA-OAEP", hash }, false, ["decrypt"]);
}

export async function decryptRsa(enc: string, pkcs8: Uint8Array): Promise<Uint8Array> {
	const e = parseEncString(enc);
	let hash: "SHA-1" | "SHA-256";
	if (e.type === 4 || e.type === 6) hash = "SHA-1";
	else if (e.type === 3 || e.type === 5) hash = "SHA-256";
	else throw new Error(`EncString di tipo ${e.type} non è RSA`);
	const key = await importRsaPrivateKey(pkcs8, hash);
	return new Uint8Array(await subtle().decrypt({ name: "RSA-OAEP" }, key, buf(e.data)));
}

/** Decrypt the account's user key from the token/sync "Key" field. */
export async function decryptUserKey(encUserKey: string, masterKey: Uint8Array): Promise<SymmetricKey> {
	const e = parseEncString(encUserKey);
	// Very old accounts encrypt the user key directly with the (unstretched) master key, without MAC.
	const wrapping = e.type === 0 ? new SymmetricKey(masterKey, null) : await stretchMasterKey(masterKey);
	try {
		return SymmetricKey.fromBytes(await decryptSymmetric(e, wrapping));
	} catch {
		throw new Error("Master password errata (impossibile decrittare la chiave del vault)");
	}
}

export function randomBytes(n: number): Uint8Array {
	const out = new Uint8Array(n);
	globalThis.crypto.getRandomValues(out);
	return out;
}

/** Encrypt to a type-2 EncString (AES-256-CBC + HMAC-SHA256), the format every current Bitwarden client writes. */
export async function encryptSymmetric(plain: Uint8Array, key: SymmetricKey): Promise<string> {
	if (!key.macKey) throw new Error("Chiave senza MAC: impossibile cifrare");
	const iv = randomBytes(16);
	const k = await subtle().importKey("raw", buf(key.encKey), { name: "AES-CBC" }, false, ["encrypt"]);
	const ct = new Uint8Array(await subtle().encrypt({ name: "AES-CBC", iv: buf(iv) }, k, buf(plain)));
	const mac = await hmacSha256(key.macKey, concat(iv, ct));
	return `2.${bytesToB64(iv)}|${bytesToB64(ct)}|${bytesToB64(mac)}`;
}

export async function encryptString(plain: string, key: SymmetricKey): Promise<string> {
	return encryptSymmetric(utf8(plain), key);
}
