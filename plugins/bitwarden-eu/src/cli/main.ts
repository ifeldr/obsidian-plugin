/**
 * `bweu`: command-line access to a Bitwarden vault on the EU cloud, sharing the
 * plugin's API, crypto and vault code. Read and write.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { HttpFn } from "../api";
import { SessionState, VaultSession, resumeVault, unlockVault } from "../session";
import { generateTotp } from "../totp";
import { CipherType, VaultItem } from "../vault";
import { ItemDraft, draftFromItem, emptyDraft, generatePassword } from "../writer";
import { CliConfig, configDir, deleteSession, hasSessionFile, loadConfig, loadSession, newSessionKey, saveConfig, saveSession, serverUrlsFor } from "./store";

const VERSION = "0.3.0";

const HELP = `bweu ${VERSION}: Bitwarden (cloud EU) da terminale

Uso: bweu <comando> [opzioni]

Configurazione e sessione
  config [--email E] [--client-id ID] [--server eu|us|custom] [--identity-url U --api-url U]
                         Mostra o imposta la configurazione (nessun segreto)
  unlock [--passwordenv VAR | --passwordfile FILE] [--raw]
                         Sblocca il vault e stampa la variabile BWEU_SESSION da esportare
  lock                   Cancella la sessione salvata
  status                 Stato della configurazione e della sessione

Lettura
  list [--search TESTO] [--folder NOME] [--json]
  get <campo> <id|nome>  campo: item | username | password | totp | uri | notes | field:<nome>
  folders [--json]
  generate [--length N] [--no-symbols]

Scrittura
  create login --name N [--username U] [--password P | --generate] [--totp T]
               [--uri URL ...] [--notes TESTO|-] [--folder NOME] [--favorite]
  create note  --name N [--notes TESTO|-] [--folder NOME] [--favorite]
  edit <id|nome> [stesse opzioni di create] [--unfavorite] [--no-folder]
  delete <id|nome>       Sposta nel cestino (ripristinabile dalla web app per 30 giorni)

Opzioni comuni
  --json                 Output JSON (per script e agenti)
  --session KEY          Alternativa alla variabile BWEU_SESSION
  -h, --help             Questo aiuto

Variabili d'ambiente
  BWEU_SESSION           Chiave di sessione stampata da \`bweu unlock\`
  BW_CLIENTID, BW_CLIENTSECRET, BWEU_EMAIL
                         Alternative a config e ai prompt (client_secret non viene mai salvato in chiaro)
  BWEU_CONFIG_DIR        Cartella di configurazione (default: ${configDir()})
`;

class CliError extends Error {}

const fetchHttp: HttpFn = async (req) => {
	const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body });
	const text = await res.text();
	let json: unknown = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {
		json = null;
	}
	return { status: res.status, json };
};

// ---- prompts --------------------------------------------------------------

function promptHidden(question: string): Promise<string> {
	const stdin = process.stdin;
	if (!stdin.isTTY) throw new CliError(`${question.trim()} richiesto ma il terminale non è interattivo: usa --passwordenv/--passwordfile o le variabili d'ambiente`);
	return new Promise((resolve, reject) => {
		process.stderr.write(question);
		let value = "";
		stdin.setRawMode(true);
		stdin.resume();
		stdin.setEncoding("utf8");
		const onData = (chunk: string) => {
			for (const ch of chunk) {
				if (ch === "\r" || ch === "\n" || ch === "\u0004") {
					cleanup();
					process.stderr.write("\n");
					return resolve(value);
				}
				if (ch === "\u0003") {
					cleanup();
					process.stderr.write("\n");
					return reject(new CliError("Annullato"));
				}
				if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
				else value += ch;
			}
		};
		const cleanup = () => {
			stdin.off("data", onData);
			stdin.setRawMode(false);
			stdin.pause();
		};
		stdin.on("data", onData);
	});
}

function readStdin(): string {
	return readFileSync(0, "utf8");
}

// ---- helpers --------------------------------------------------------------

const out = (s: string): void => {
	process.stdout.write(s.endsWith("\n") ? s : s + "\n");
};
const json = (v: unknown) => out(JSON.stringify(v, null, 2));

function itemJson(i: VaultItem) {
	return {
		id: i.id,
		type: CipherType[i.type] ?? i.type,
		name: i.name,
		folder: i.folder ?? null,
		organizationId: i.organizationId ?? null,
		favorite: i.favorite,
		username: i.username ?? null,
		password: i.password ?? null,
		totp: i.totp ?? null,
		uris: i.uris,
		notes: i.notes ?? null,
		fields: i.fields,
	};
}

/** Summary without secrets, for lists. */
function itemSummary(i: VaultItem) {
	return { id: i.id, type: CipherType[i.type] ?? i.type, name: i.name, username: i.username ?? null, folder: i.folder ?? null, uris: i.uris };
}

function matches(i: VaultItem, q: string): boolean {
	const s = q.toLowerCase();
	return [i.name, i.username ?? "", i.folder ?? "", ...i.uris].some((v) => v.toLowerCase().includes(s));
}

function resolveItem(items: VaultItem[], ref: string): VaultItem {
	const byId = items.find((i) => i.id === ref);
	if (byId) return byId;
	const exact = items.filter((i) => i.name.toLowerCase() === ref.toLowerCase());
	if (exact.length === 1) return exact[0];
	const found = exact.length > 1 ? exact : items.filter((i) => matches(i, ref));
	if (found.length === 1) return found[0];
	if (found.length === 0) throw new CliError(`Nessun elemento corrisponde a “${ref}”`);
	const list = found
		.slice(0, 20)
		.map((i) => `  ${i.id}  ${i.name}${i.username ? ` (${i.username})` : ""}`)
		.join("\n");
	throw new CliError(`“${ref}” corrisponde a ${found.length} elementi, usa l'id:\n${list}`);
}

// ---- commands -------------------------------------------------------------

type Values = Record<string, string | boolean | string[] | undefined>;

function str(v: Values, k: string): string | undefined {
	const x = v[k];
	return typeof x === "string" ? x : undefined;
}

async function cmdConfig(cfg: CliConfig, v: Values): Promise<void> {
	let changed = false;
	const set = (k: keyof CliConfig, val: string | undefined) => {
		if (val === undefined) return;
		(cfg as unknown as Record<string, string>)[k] = val.trim();
		changed = true;
	};
	const server = str(v, "server");
	if (server && !["eu", "us", "custom"].includes(server)) throw new CliError("--server deve essere eu, us o custom");
	set("server", server);
	set("email", str(v, "email"));
	set("clientId", str(v, "client-id"));
	set("identityUrl", str(v, "identity-url"));
	set("apiUrl", str(v, "api-url"));
	if (changed) saveConfig(cfg);
	const view = { ...cfg, configDir: configDir() };
	if (v.json) json(view);
	else for (const [k, val] of Object.entries(view)) out(`${k}: ${val ?? ""}`);
}

async function cmdUnlock(cfg: CliConfig, v: Values): Promise<void> {
	const email = process.env.BWEU_EMAIL ?? cfg.email;
	const clientId = process.env.BW_CLIENTID ?? cfg.clientId;
	if (!email || !clientId) throw new CliError("Imposta prima email e client_id: bweu config --email TUA@EMAIL --client-id user.xxxx");
	const clientSecret = process.env.BW_CLIENTSECRET ?? (await promptHidden("client_secret: "));

	let password: string;
	const penv = str(v, "passwordenv");
	const pfile = str(v, "passwordfile");
	if (penv) {
		password = process.env[penv] ?? "";
		if (!password) throw new CliError(`La variabile ${penv} è vuota`);
	} else if (pfile) {
		password = readFileSync(pfile, "utf8").replace(/\r?\n$/, "");
	} else {
		password = await promptHidden("Master password: ");
	}

	const session = await unlockVault(fetchHttp, serverUrlsFor(cfg), {
		email,
		clientId,
		clientSecret,
		masterPassword: password,
		deviceId: cfg.deviceId,
		deviceName: "Obsidian CLI",
	});
	const key = newSessionKey();
	await saveSession(session.exportState(), key);
	if (v.raw) return out(key);
	process.stderr.write(`Vault sbloccato: ${session.items.length} elementi${session.failed ? `, ${session.failed} non decrittabili` : ""}.\n`);
	process.stderr.write("Esporta la chiave di sessione nella shell (bash/zsh, poi PowerShell):\n\n");
	out(`export BWEU_SESSION="${key}"`);
	process.stderr.write(`\n$env:BWEU_SESSION="${key}"\n`);
}

async function openSession(cfg: CliConfig, v: Values): Promise<{ session: VaultSession; key: string; before: SessionState }> {
	const key = str(v, "session") ?? process.env.BWEU_SESSION;
	const state = await loadSession(key);
	const session = await resumeVault(fetchHttp, serverUrlsFor(cfg), state);
	return { session, key: key!, before: state };
}

function applyFlags(d: ItemDraft, v: Values, folderId: string | null | undefined): void {
	const name = str(v, "name");
	if (name !== undefined) d.name = name;
	const notes = str(v, "notes");
	if (notes !== undefined) d.notes = notes === "-" ? readStdin().replace(/\r?\n$/, "") : notes;
	if (folderId !== undefined) d.folderId = folderId;
	if (v.favorite) d.favorite = true;
	if (v.unfavorite) d.favorite = false;
	if (d.type !== CipherType.Login) {
		for (const k of ["username", "password", "totp", "uri", "generate"]) {
			if (v[k] !== undefined) throw new CliError(`--${k} vale solo per i login`);
		}
		return;
	}
	const username = str(v, "username");
	if (username !== undefined) d.username = username;
	const password = str(v, "password");
	if (password !== undefined && v.generate) throw new CliError("Usa --password oppure --generate, non entrambi");
	if (password !== undefined) d.password = password === "-" ? readStdin().replace(/\r?\n$/, "") : password;
	if (v.generate) d.password = generatePassword(Number(str(v, "length") ?? 20), !v["no-symbols"]);
	const totp = str(v, "totp");
	if (totp !== undefined) d.totp = totp.trim();
	if (Array.isArray(v.uri)) d.uris = v.uri.map((u) => u.trim()).filter(Boolean);
}

async function folderFlag(session: VaultSession, v: Values): Promise<string | null | undefined> {
	if (v["no-folder"]) return null;
	const ref = str(v, "folder");
	if (ref === undefined) return undefined;
	const f = session.folders.find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
	if (f) return f.id;
	const created = await session.createFolder(ref);
	process.stderr.write(`Creata la cartella “${created.name}”\n`);
	return created.id;
}

async function fieldValue(item: VaultItem, field: string): Promise<string | undefined> {
	switch (field) {
		case "username":
			return item.username;
		case "password":
			return item.password;
		case "totp":
			return item.totp ? (await generateTotp(item.totp)).code : undefined;
		case "uri":
			return item.uris[0];
		case "notes":
			return item.notes;
		default:
			if (field.startsWith("field:")) {
				const name = field.slice(6).toLowerCase();
				return item.fields.find((f) => f.name.toLowerCase() === name)?.value;
			}
			throw new CliError(`Campo sconosciuto: ${field}`);
	}
}

async function run(argv: string[]): Promise<void> {
	const { values: v, positionals: pos } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			help: { type: "boolean", short: "h" },
			version: { type: "boolean", short: "v" },
			json: { type: "boolean" },
			raw: { type: "boolean" },
			session: { type: "string" },
			passwordenv: { type: "string" },
			passwordfile: { type: "string" },
			email: { type: "string" },
			"client-id": { type: "string" },
			server: { type: "string" },
			"identity-url": { type: "string" },
			"api-url": { type: "string" },
			search: { type: "string" },
			folder: { type: "string" },
			"no-folder": { type: "boolean" },
			name: { type: "string" },
			username: { type: "string" },
			password: { type: "string" },
			generate: { type: "boolean" },
			length: { type: "string" },
			"no-symbols": { type: "boolean" },
			totp: { type: "string" },
			uri: { type: "string", multiple: true },
			notes: { type: "string" },
			favorite: { type: "boolean" },
			unfavorite: { type: "boolean" },
		},
	});
	const [cmd, ...args] = pos;
	if (v.version || cmd === "version") return out(VERSION);
	if (v.help || !cmd || cmd === "help") return out(HELP);
	if (cmd === "generate") return out(generatePassword(Number(v.length ?? 20), !v["no-symbols"]));

	const cfg = loadConfig();
	if (cmd === "config") return cmdConfig(cfg, v);
	if (cmd === "unlock") return cmdUnlock(cfg, v);
	if (cmd === "lock") {
		out(deleteSession() ? "Sessione cancellata" : "Nessuna sessione attiva");
		return;
	}
	if (cmd === "status") {
		const st = {
			server: serverUrlsFor(cfg),
			email: process.env.BWEU_EMAIL ?? cfg.email ?? null,
			clientId: process.env.BW_CLIENTID ?? cfg.clientId ?? null,
			sessionFile: hasSessionFile(),
			sessionKeySet: Boolean(str(v, "session") ?? process.env.BWEU_SESSION),
		};
		if (v.json) return json(st);
		for (const [k, val] of Object.entries(st)) out(`${k}: ${typeof val === "object" && val ? JSON.stringify(val) : val}`);
		return;
	}

	const known = ["list", "get", "folders", "create", "edit", "delete"];
	if (!known.includes(cmd)) throw new CliError(`Comando sconosciuto: ${cmd}. Vedi bweu --help`);

	const { session, key } = await openSession(cfg, v);
	try {
		switch (cmd) {
			case "list": {
				let items = session.items;
				const search = str(v, "search");
				const folder = str(v, "folder");
				if (search) items = items.filter((i) => matches(i, search));
				if (folder) items = items.filter((i) => (i.folder ?? "").toLowerCase() === folder.toLowerCase());
				if (v.json) return json(items.map(itemSummary));
				for (const i of items) out(`${i.id}  ${i.name}${i.username ? `  (${i.username})` : ""}${i.folder ? `  [${i.folder}]` : ""}`);
				return;
			}
			case "folders":
				if (v.json) return json(session.folders);
				for (const f of session.folders) out(`${f.id}  ${f.name}`);
				return;
			case "get": {
				const [field, ref] = args;
				if (!field || !ref) throw new CliError("Uso: bweu get <campo> <id|nome>");
				const item = resolveItem(session.items, ref);
				if (field === "item") return json(itemJson(item));
				const value = await fieldValue(item, field);
				if (value === undefined) throw new CliError(`“${item.name}” non ha il campo ${field}`);
				return v.json ? json({ id: item.id, field, value }) : out(value);
			}
			case "create": {
				const kind = args[0];
				if (kind !== "login" && kind !== "note") throw new CliError("Uso: bweu create login|note --name …");
				if (!str(v, "name")) throw new CliError("--name è obbligatorio");
				const d = emptyDraft(kind === "login" ? CipherType.Login : CipherType.SecureNote);
				applyFlags(d, v, await folderFlag(session, v));
				const item = await session.create(d);
				return v.json ? json(itemJson(item)) : out(`Creato ${item.id}  ${item.name}`);
			}
			case "edit": {
				if (!args[0]) throw new CliError("Uso: bweu edit <id|nome> [opzioni]");
				const current = resolveItem(session.items, args[0]);
				const d = draftFromItem(current);
				applyFlags(d, v, await folderFlag(session, v));
				const item = await session.update(current.id, d);
				return v.json ? json(itemJson(item)) : out(`Salvato ${item.id}  ${item.name}`);
			}
			case "delete": {
				if (!args[0]) throw new CliError("Uso: bweu delete <id|nome>");
				const item = resolveItem(session.items, args[0]);
				await session.trash(item.id);
				return v.json ? json({ id: item.id, trashed: true }) : out(`Spostato nel cestino: ${item.id}  ${item.name}`);
			}
		}
	} finally {
		// Persist a refreshed access token for the next command.
		await saveSession(session.exportState(), key);
	}
}

run(process.argv.slice(2)).catch((e: unknown) => {
	const msg = e instanceof Error ? e.message : String(e);
	process.stderr.write(`Errore: ${msg}\n`);
	process.exit(1);
});
