/** TOTP (RFC 6238) generation for the "totp" field of Bitwarden logins. */

export interface TotpParams {
	secret: Uint8Array;
	digits: number;
	period: number;
	algorithm: "SHA-1" | "SHA-256" | "SHA-512";
}

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Decode(input: string): Uint8Array {
	const clean = input.toUpperCase().replace(/[\s=-]/g, "");
	const out: number[] = [];
	let bits = 0;
	let value = 0;
	for (const ch of clean) {
		const idx = B32.indexOf(ch);
		if (idx < 0) throw new Error("Segreto TOTP non valido (base32)");
		value = (value << 5) | idx;
		bits += 5;
		if (bits >= 8) {
			out.push((value >>> (bits - 8)) & 0xff);
			bits -= 8;
		}
	}
	return new Uint8Array(out);
}

export function parseTotp(raw: string): TotpParams {
	const s = raw.trim();
	if (s.toLowerCase().startsWith("otpauth://")) {
		const url = new URL(s);
		const q = url.searchParams;
		const algo = (q.get("algorithm") ?? "SHA1").toUpperCase().replace("SHA", "SHA-");
		if (algo !== "SHA-1" && algo !== "SHA-256" && algo !== "SHA-512") throw new Error(`Algoritmo TOTP non supportato: ${algo}`);
		return {
			secret: base32Decode(q.get("secret") ?? ""),
			digits: Number(q.get("digits") ?? 6),
			period: Number(q.get("period") ?? 30),
			algorithm: algo,
		};
	}
	if (s.toLowerCase().startsWith("steam://")) throw new Error("I codici Steam Guard non sono supportati");
	return { secret: base32Decode(s), digits: 6, period: 30, algorithm: "SHA-1" };
}

export async function generateTotp(raw: string, nowMs: number = Date.now()): Promise<{ code: string; remaining: number }> {
	const p = parseTotp(raw);
	const counter = Math.floor(nowMs / 1000 / p.period);
	const msg = new Uint8Array(8);
	new DataView(msg.buffer).setBigUint64(0, BigInt(counter));
	const key = await globalThis.crypto.subtle.importKey(
		"raw",
		new Uint8Array(p.secret).buffer as ArrayBuffer,
		{ name: "HMAC", hash: p.algorithm },
		false,
		["sign"],
	);
	const h = new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", key, msg));
	const off = h[h.length - 1] & 0x0f;
	const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
	const code = (bin % 10 ** p.digits).toString().padStart(p.digits, "0");
	const remaining = p.period - (Math.floor(nowMs / 1000) % p.period);
	return { code, remaining };
}
