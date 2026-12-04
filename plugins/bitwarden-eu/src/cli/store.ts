/**
 * On-disk state for the CLI.
 *
 * - config.json: non-secret settings (server, email, client_id, device id).
 * - session.json: the unlocked session (user key, access token, client_secret),
 *   encrypted with a random session key that is never written to disk: it lives
 *   only in the BWEU_SESSION environment variable of the user's shell.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { EU_SERVER, ServerUrls, US_SERVER } from "../api";
import { SymmetricKey, b64ToBytes, bytesToB64, decryptToString, encryptString, randomBytes } from "../crypto";
import type { SessionState } from "../session";

export interface CliConfig {
	server: "eu" | "us" | "custom";
	identityUrl?: string;
	apiUrl?: string;
	email?: string;
	clientId?: string;
	deviceId: string;
}

export function configDir(): string {
	if (process.env.BWEU_CONFIG_DIR) return process.env.BWEU_CONFIG_DIR;
	if (process.platform === "win32" && process.env.APPDATA) return join(process.env.APPDATA, "bitwarden-eu");
	return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "bitwarden-eu");
}

const configPath = () => join(configDir(), "config.json");
const sessionPath = () => join(configDir(), "session.json");

function ensureDir(): void {
	mkdirSync(configDir(), { recursive: true, mode: 0o700 });
}

export function loadConfig(): CliConfig {
	let cfg: Partial<CliConfig> = {};
	if (existsSync(configPath())) cfg = JSON.parse(readFileSync(configPath(), "utf8")) as Partial<CliConfig>;
	const out: CliConfig = { server: "eu", ...cfg, deviceId: cfg.deviceId ?? randomUUID() };
	if (!cfg.deviceId) saveConfig(out);
	return out;
}

export function saveConfig(cfg: CliConfig): void {
	ensureDir();
	writeFileSync(configPath(), JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
}

export function serverUrlsFor(cfg: CliConfig): ServerUrls {
	if (cfg.server === "us") return US_SERVER;
	if (cfg.server === "custom") {
		if (!cfg.identityUrl || !cfg.apiUrl) throw new Error("Server personalizzato: imposta --identity-url e --api-url con `bweu config`");
		return { identity: cfg.identityUrl.replace(/\/+$/, ""), api: cfg.apiUrl.replace(/\/+$/, "") };
	}
	return EU_SERVER;
}

export function newSessionKey(): string {
	return bytesToB64(randomBytes(64));
}

function sessionKey(b64: string): SymmetricKey {
	const bytes = b64ToBytes(b64.trim());
	if (bytes.length !== 64) throw new Error("BWEU_SESSION non valida");
	return SymmetricKey.fromBytes(bytes);
}

export async function saveSession(state: SessionState, key: string): Promise<void> {
	ensureDir();
	const data = await encryptString(JSON.stringify(state), sessionKey(key));
	writeFileSync(sessionPath(), JSON.stringify({ version: 1, data }) + "\n", { mode: 0o600 });
}

export async function loadSession(key: string | undefined): Promise<SessionState> {
	if (!key) throw new Error("Vault bloccato: esegui `bweu unlock` ed esporta BWEU_SESSION (o passa --session)");
	if (!existsSync(sessionPath())) throw new Error("Nessuna sessione attiva: esegui `bweu unlock`");
	const file = JSON.parse(readFileSync(sessionPath(), "utf8")) as { data: string };
	try {
		return JSON.parse(await decryptToString(file.data, sessionKey(key))) as SessionState;
	} catch {
		throw new Error("BWEU_SESSION non corrisponde alla sessione salvata: esegui di nuovo `bweu unlock`");
	}
}

export function deleteSession(): boolean {
	if (!existsSync(sessionPath())) return false;
	rmSync(sessionPath());
	return true;
}

export function hasSessionFile(): boolean {
	return existsSync(sessionPath());
}
