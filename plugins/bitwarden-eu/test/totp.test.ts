import { describe, expect, it } from "vitest";
import { base32Decode, generateTotp } from "../src/totp";

// RFC 6238 Appendix B, SHA-1 secret "12345678901234567890".
const SECRET_B32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("TOTP", () => {
	it("decodes base32", () => {
		expect(Buffer.from(base32Decode(SECRET_B32)).toString()).toBe("12345678901234567890");
	});

	it.each([
		[59, "94287082"],
		[1111111109, "07081804"],
		[1234567890, "89005924"],
		[2000000000, "69279037"],
	])("RFC 6238 vector at t=%i", async (t, expected) => {
		const { code } = await generateTotp(`otpauth://totp/x?secret=${SECRET_B32}&digits=8`, t * 1000);
		expect(code).toBe(expected);
	});

	it("defaults to 6 digits / 30 s for a bare secret", async () => {
		const { code, remaining } = await generateTotp(SECRET_B32, 59_000);
		expect(code).toBe("287082");
		expect(remaining).toBe(1);
	});
});
