import { describe, expect, it } from "vitest";
import { generatePassword } from "../src/writer";

describe("generatePassword", () => {
	it("has the requested length and every character class", () => {
		for (let i = 0; i < 50; i++) {
			const p = generatePassword(16);
			expect(p).toHaveLength(16);
			expect(p).toMatch(/[a-z]/);
			expect(p).toMatch(/[A-Z]/);
			expect(p).toMatch(/[0-9]/);
			expect(p).toMatch(/[!@#$%^&*\-_=+?]/);
		}
	});

	it("can omit symbols", () => {
		expect(generatePassword(20, false)).toMatch(/^[A-Za-z0-9]{20}$/);
	});
});
