/**
 * End-to-end test of the bundled `bweu` CLI: each command runs as a separate Node
 * process against a local HTTP server that wraps the fake Bitwarden server.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { createServer, Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AddressInfo } from "node:net";
import { build } from "esbuild";
import { EMAIL, PASSWORD, buildServer } from "./fakeServer";
import { decType2 } from "./fixtures";

let srv: ReturnType<typeof buildServer>;
let http: Server;
let dir: string;
let bundle: string;
let base: string;
let session = "";

function bweu(args: string[], env: Record<string, string> = {}, stdin = ""): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		const p = spawn(process.execPath, [bundle, ...args], {
			env: { PATH: process.env.PATH ?? "", BWEU_CONFIG_DIR: join(dir, "cfg"), BWEU_SESSION: session, ...env },
		});
		let stdout = "";
		let stderr = "";
		p.stdout.on("data", (d) => (stdout += d));
		p.stderr.on("data", (d) => (stderr += d));
		p.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
		p.stdin.end(stdin);
	});
}

beforeAll(async () => {
	dir = mkdtempSync(join(tmpdir(), "bweu-test-"));
	bundle = join(dir, "bweu.cjs");
	await build({ entryPoints: [join(__dirname, "../src/cli/main.ts")], bundle: true, platform: "node", format: "cjs", outfile: bundle, logLevel: "silent" });

	srv = buildServer();
	http = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", async () => {
			const [, svc, ...rest] = (req.url ?? "").split("/");
			const host = svc === "identity" ? "https://identity.bitwarden.eu" : "https://api.bitwarden.eu";
			const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.replace(/(^|-)\w/g, (m) => m.toUpperCase()), String(v)]));
			const r = await srv.http({ url: `${host}/${rest.join("/")}`, method: req.method as "GET", headers, body: body || undefined });
			res.writeHead(r.status, { "Content-Type": "application/json" });
			res.end(r.json === null ? "" : JSON.stringify(r.json));
		});
	});
	await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterAll(() => {
	http?.close();
	rmSync(dir, { recursive: true, force: true });
});

describe("bweu CLI", () => {
	it("configures and unlocks non-interactively", async () => {
		const c = await bweu(["config", "--server", "custom", "--identity-url", `${base}/identity`, "--api-url", `${base}/api`, "--email", EMAIL, "--client-id", "user.abc"]);
		expect(c.code).toBe(0);
		const u = await bweu(["unlock", "--passwordenv", "MP", "--raw"], { MP: PASSWORD, BW_CLIENTSECRET: "secret" });
		expect(u.stderr).toBe("");
		expect(u.code).toBe(0);
		session = u.stdout.trim();
		expect(session.length).toBeGreaterThan(40);

		// Nothing secret is stored in clear on disk.
		const files = readFileSync(join(dir, "cfg", "session.json"), "utf8") + readFileSync(join(dir, "cfg", "config.json"), "utf8");
		for (const secret of ["secret", PASSWORD, "pa$$w0rd", session]) expect(files).not.toContain(secret);
	});

	it("rejects a wrong session key", async () => {
		const r = await bweu(["list"], { BWEU_SESSION: Buffer.alloc(64, 1).toString("base64") });
		expect(r.code).toBe(1);
		expect(r.stderr).toMatch(/non corrisponde/);
	});

	it("lists without secrets and reads fields", async () => {
		const l = await bweu(["list", "--json"]);
		expect(l.code).toBe(0);
		const items = JSON.parse(l.stdout);
		expect(items.map((i: { name: string }) => i.name)).toEqual(["Banca", "Nota condivisa", "Posta"]);
		expect(l.stdout).not.toContain("pa$$w0rd");

		expect((await bweu(["get", "password", "Posta"])).stdout).toBe("pa$$w0rd\n");
		expect((await bweu(["get", "username", "mail.example.eu"])).stdout).toBe("lorenzo\n");
		expect((await bweu(["get", "field:pin", "Posta"])).stdout).toBe("1234\n");
		expect((await bweu(["get", "totp", "Posta"])).stdout).toMatch(/^\d{6}\n$/);
		const item = JSON.parse((await bweu(["get", "item", "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"])).stdout);
		expect(item).toMatchObject({ name: "Posta", folder: "Lavoro", uris: ["https://mail.example.eu"] });

		const amb = await bweu(["get", "password", "a"]);
		expect(amb.code).toBe(1);
		expect(amb.stderr).toMatch(/corrisponde a \d+ elementi/);
	});

	it("creates, edits and trashes items", async () => {
		const c = await bweu(["create", "login", "--name", "Forum", "--username", "lor", "--generate", "--uri", "https://forum.example.eu", "--folder", "Nuova", "--json"]);
		expect(c.code).toBe(0);
		const created = JSON.parse(c.stdout);
		expect(created).toMatchObject({ name: "Forum", username: "lor", folder: "Nuova" });
		expect(created.password).toHaveLength(20);
		expect(decType2(srv.sync.folders.at(-1).name, srv.userKey)).toBe("Nuova");

		const n = await bweu(["create", "note", "--name", "Appunti", "--notes", "-"], {}, "riga 1\nriga 2\n");
		expect(n.code).toBe(0);
		expect((await bweu(["get", "notes", "Appunti"])).stdout).toBe("riga 1\nriga 2\n");

		const e = await bweu(["edit", "Banca", "--password", "cambiata", "--favorite"]);
		expect(e.code).toBe(0);
		const stored = srv.sync.ciphers.find((x: { id?: string }) => x.id === "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");
		expect(decType2(stored.login.password, srv.itemKey)).toBe("cambiata");
		expect(stored.favorite).toBe(true);
		expect((await bweu(["get", "password", "Banca"])).stdout).toBe("cambiata\n");

		const bad = await bweu(["edit", "Nota condivisa", "--password", "x"]);
		expect(bad.code).toBe(1);
		expect(bad.stderr).toMatch(/solo per i login/);

		const d = await bweu(["delete", "Posta"]);
		expect(d.code).toBe(0);
		const names = JSON.parse((await bweu(["list", "--json"])).stdout).map((i: { name: string }) => i.name);
		expect(names).not.toContain("Posta");
		expect(names).toContain("Forum");
	});

	it("only logs in once across commands (token is reused from the encrypted session)", () => {
		expect(srv.requests.filter((r) => r.url.endsWith("/connect/token"))).toHaveLength(1);
	});

	it("lock removes the session", async () => {
		expect((await bweu(["lock"])).stdout).toMatch(/cancellata/);
		const r = await bweu(["list"]);
		expect(r.code).toBe(1);
		expect(r.stderr).toMatch(/Nessuna sessione/);
	});
});
