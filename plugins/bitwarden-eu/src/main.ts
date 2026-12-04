import { Editor, MarkdownPostProcessorContext, MarkdownRenderChild, Notice, Plugin, requestUrl } from "obsidian";
import { HttpFn } from "./api";
import { VaultSession, unlockVault } from "./session";
import { BitwardenSettingTab, BitwardenSettings, DEFAULT_SETTINGS, serverUrls } from "./settings";
import { generateTotp } from "./totp";
import { FieldChoice, FieldKind, FieldSuggestModal, ItemEditModal, ItemSuggestModal, UnlockModal, describeItem, fieldChoices } from "./ui";
import { CipherType, VaultItem } from "./vault";
import { ItemDraft, draftFromItem, emptyDraft } from "./writer";

const obsidianHttp: HttpFn = async (req) => {
	const res = await requestUrl({ url: req.url, method: req.method, headers: req.headers, body: req.body, throw: false });
	let json: unknown = null;
	try {
		json = res.json;
	} catch {
		json = null;
	}
	return { status: res.status, json };
};

export default class BitwardenPlugin extends Plugin {
	settings: BitwardenSettings = { ...DEFAULT_SETTINGS };
	private session: VaultSession | null = null;
	private lockTimer: number | null = null;
	private clipboardTimer: number | null = null;
	private statusEl: HTMLElement | null = null;
	private unlocking: Promise<boolean> | null = null;
	private readonly blocks = new Set<BitwardenBlock>();

	async onload(): Promise<void> {
		await this.loadSettings();
		if (!this.settings.deviceId) {
			this.settings.deviceId = crypto.randomUUID();
			await this.saveSettings();
		}

		this.addSettingTab(new BitwardenSettingTab(this.app, this));
		this.statusEl = this.addStatusBarItem();
		this.statusEl.addClass("bitwarden-eu-status");
		this.statusEl.onClickEvent(() => (this.session ? this.lock() : void this.ensureUnlocked()));
		this.updateStatus();

		this.addRibbonIcon("key-round", "Bitwarden: cerca e copia", () => this.searchAndCopy());

		this.addCommand({ id: "unlock", name: "Sblocca vault", callback: () => void this.ensureUnlocked() });
		this.addCommand({ id: "lock", name: "Blocca vault", callback: () => this.lock() });
		this.addCommand({ id: "sync", name: "Sincronizza vault", callback: () => void this.resync() });
		this.addCommand({ id: "search-copy", name: "Cerca e copia negli appunti", callback: () => this.searchAndCopy() });
		this.addCommand({
			id: "insert-block",
			name: "Inserisci scheda credenziale (blocco bitwarden)",
			editorCallback: (editor) => this.pickItem((item) => this.insertBlock(editor, item)),
		});
		this.addCommand({
			id: "insert-username",
			name: "Inserisci username",
			editorCallback: (editor) => this.pickItem((item) => this.insertField(editor, item, "username")),
		});
		this.addCommand({
			id: "insert-link",
			name: "Inserisci link al sito",
			editorCallback: (editor) =>
				this.pickItem((item) => {
					const uri = item.uris[0];
					if (!uri) return new Notice("Questo elemento non ha un URL");
					editor.replaceSelection(`[${item.name}](${uri})`);
				}),
		});
		this.addCommand({
			id: "insert-password",
			name: "Inserisci password in chiaro nella nota",
			editorCallback: (editor) => this.pickItem((item) => this.insertField(editor, item, "password")),
		});
		this.addCommand({
			id: "insert-totp",
			name: "Inserisci codice TOTP corrente",
			editorCallback: (editor) => this.pickItem((item) => this.insertField(editor, item, "totp")),
		});

		this.addCommand({ id: "new-item", name: "Nuovo elemento", callback: () => void this.newItem() });
		this.addCommand({
			id: "new-item-from-selection",
			name: "Nuovo elemento dalla selezione (diventa la nota sicura)",
			editorCallback: (editor) => void this.newItem(editor),
		});
		this.addCommand({ id: "edit-item", name: "Modifica o elimina elemento", callback: () => this.pickItem((item) => this.editItem(item)) });

		this.registerMarkdownCodeBlockProcessor("bitwarden", (source, el, ctx) => this.renderBlock(source, el, ctx));
	}

	onunload(): void {
		this.lock(true);
	}

	async loadSettings(): Promise<void> {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<BitwardenSettings> | null) };
	}

	async saveSettings(): Promise<void> {
		const toSave = { ...this.settings };
		if (!toSave.rememberClientSecret) toSave.clientSecret = "";
		await this.saveData(toSave);
	}

	// ---- lock state -------------------------------------------------------

	isUnlocked(): boolean {
		return this.session !== null;
	}

	/** Reset the inactivity timer. */
	touch(): void {
		if (this.lockTimer !== null) window.clearTimeout(this.lockTimer);
		this.lockTimer = null;
		if (this.session && this.settings.autoLockMinutes > 0) {
			this.lockTimer = window.setTimeout(() => {
				this.lock();
				new Notice("Bitwarden: vault bloccato per inattività");
			}, this.settings.autoLockMinutes * 60_000);
		}
	}

	lock(silent = false): void {
		this.session?.close();
		this.session = null;
		if (this.lockTimer !== null) window.clearTimeout(this.lockTimer);
		this.lockTimer = null;
		this.updateStatus();
		this.refreshBlocks();
		if (!silent) new Notice("Bitwarden: vault bloccato");
	}

	private updateStatus(): void {
		this.statusEl?.setText(this.session ? "🔓 Bitwarden" : "🔒 Bitwarden");
		this.statusEl?.setAttr("aria-label", this.session ? "Clic per bloccare" : "Clic per sbloccare");
	}

	private refreshBlocks(): void {
		for (const b of this.blocks) b.render();
	}

	registerBlock(b: BitwardenBlock): void {
		this.blocks.add(b);
	}

	unregisterBlock(b: BitwardenBlock): void {
		this.blocks.delete(b);
	}

	/** Prompt for the master password if needed. Resolves true once unlocked. */
	ensureUnlocked(): Promise<boolean> {
		if (this.session) {
			this.touch();
			return Promise.resolve(true);
		}
		if (this.unlocking) return this.unlocking;
		const s = this.settings;
		if (!s.email || !s.clientId) {
			new Notice("Bitwarden: imposta email e client_id nelle impostazioni del plugin");
			return Promise.resolve(false);
		}
		const askSecret = !s.rememberClientSecret || !s.clientSecret;
		this.unlocking = new Promise<boolean>((resolve) => {
			let done = false;
			const modal = new UnlockModal(this.app, s.email, askSecret, (password, secret) => {
				done = true;
				void this.doUnlock(password, askSecret ? secret : s.clientSecret).then(resolve);
			});
			const origClose = modal.onClose.bind(modal);
			modal.onClose = () => {
				origClose();
				if (!done) resolve(false);
			};
			modal.open();
		}).finally(() => (this.unlocking = null));
		return this.unlocking;
	}

	private async doUnlock(masterPassword: string, clientSecret: string): Promise<boolean> {
		const notice = new Notice("Bitwarden: sblocco in corso…", 0);
		try {
			const s = this.settings;
			const session = await unlockVault(obsidianHttp, serverUrls(s), {
				email: s.email,
				clientId: s.clientId,
				clientSecret,
				masterPassword,
				deviceId: s.deviceId,
				deviceName: "Obsidian",
			});
			this.session = session;
			this.updateStatus();
			this.touch();
			this.refreshBlocks();
			const skipped = session.failed ? ` (${session.failed} non decrittabili)` : "";
			new Notice(`Bitwarden: vault sbloccato, ${session.items.length} elementi${skipped}`);
			return true;
		} catch (e) {
			new Notice(`Bitwarden: ${e instanceof Error ? e.message : String(e)}`, 8000);
			return false;
		} finally {
			notice.hide();
		}
	}

	private async resync(): Promise<void> {
		if (!this.session) {
			await this.ensureUnlocked();
			return;
		}
		try {
			await this.session.refresh();
			this.touch();
			this.refreshBlocks();
			new Notice(`Bitwarden: vault sincronizzato, ${this.session.items.length} elementi`);
		} catch (e) {
			new Notice(`Bitwarden: ${e instanceof Error ? e.message : String(e)}`, 8000);
		}
	}

	// ---- writing ----------------------------------------------------------

	private async saveDraft(draft: ItemDraft, newFolderName: string | null, id: string | null): Promise<VaultItem> {
		const session = this.session;
		if (!session) throw new Error("Vault bloccato");
		if (newFolderName) draft.folderId = (await session.createFolder(newFolderName)).id;
		const item = id ? await session.update(id, draft) : await session.create(draft);
		this.touch();
		this.refreshBlocks();
		return item;
	}

	/** Open the editor for a new item. From an editor, the selection becomes the note and the card is inserted. */
	async newItem(editor?: Editor): Promise<void> {
		if (!(await this.ensureUnlocked()) || !this.session) return;
		const draft = emptyDraft(editor ? CipherType.SecureNote : CipherType.Login);
		const selection = editor?.getSelection() ?? "";
		if (selection) {
			draft.notes = selection;
			draft.name = selection.split("\n")[0].slice(0, 60);
		}
		new ItemEditModal(this.app, draft, this.session.folders, true, {
			save: async (d, folder) => {
				const item = await this.saveDraft(d, folder, null);
				new Notice(`Bitwarden: “${item.name}” creato`);
				if (editor) this.insertBlock(editor, item);
			},
		}).open();
	}

	editItem(item: VaultItem): void {
		if (!this.session) return;
		new ItemEditModal(this.app, draftFromItem(item), this.session.folders, false, {
			save: async (d, folder) => {
				const saved = await this.saveDraft(d, folder, item.id);
				new Notice(`Bitwarden: “${saved.name}” salvato`);
			},
			trash: async () => {
				await this.session?.trash(item.id);
				this.refreshBlocks();
				new Notice(`Bitwarden: “${item.name}” spostato nel cestino`);
			},
		}).open();
	}

	// ---- actions ----------------------------------------------------------

	getItem(id: string): VaultItem | undefined {
		return this.session?.getItem(id);
	}

	private pickItem(onPick: (item: VaultItem) => void): void {
		void this.ensureUnlocked().then((ok) => {
			if (!ok || !this.session) return;
			new ItemSuggestModal(this.app, this.session.items, (item) => {
				this.touch();
				onPick(item);
			}).open();
		});
	}

	private searchAndCopy(): void {
		this.pickItem((item) => {
			const choices = fieldChoices(item);
			if (!choices.length) return new Notice("Nessun campo da copiare");
			new FieldSuggestModal(this.app, choices, (c) => void this.copyField(item, c)).open();
		});
	}

	async fieldValue(item: VaultItem, kind: FieldKind): Promise<string | undefined> {
		switch (kind) {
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
			case "cardNumber":
				return item.cardNumber;
			case "cardCode":
				return item.cardCode;
			default: {
				const idx = Number(kind.slice("custom:".length));
				return item.fields[idx]?.value;
			}
		}
	}

	async copyField(item: VaultItem, choice: FieldChoice): Promise<void> {
		try {
			const value = await this.fieldValue(item, choice.kind);
			if (value === undefined) return void new Notice("Campo vuoto");
			await this.copySecret(value, choice.secret);
			new Notice(`${choice.label} di “${item.name}” copiato`);
		} catch (e) {
			new Notice(`Bitwarden: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	async copySecret(value: string, secret: boolean): Promise<void> {
		await navigator.clipboard.writeText(value);
		this.touch();
		const secs = this.settings.clipboardClearSeconds;
		if (!secret || secs <= 0) return;
		if (this.clipboardTimer !== null) window.clearTimeout(this.clipboardTimer);
		this.clipboardTimer = window.setTimeout(async () => {
			this.clipboardTimer = null;
			try {
				if ((await navigator.clipboard.readText()) === value) await navigator.clipboard.writeText("");
			} catch {
				/* clipboard read not permitted: leave it */
			}
		}, secs * 1000);
	}

	private async insertField(editor: Editor, item: VaultItem, kind: FieldKind): Promise<void> {
		try {
			const value = await this.fieldValue(item, kind);
			if (value === undefined) return void new Notice("Questo elemento non ha il campo richiesto");
			editor.replaceSelection(value);
		} catch (e) {
			new Notice(`Bitwarden: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	insertBlock(editor: Editor, item: VaultItem): void {
		// Only the item id and a readable label are written to the note: no secrets.
		editor.replaceSelection("```bitwarden\n" + `id: ${item.id}\n` + `# ${describeItem(item).replace(/\n/g, " ")}\n` + "```\n");
	}

	private renderBlock(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
		const id = /^\s*id\s*:\s*([0-9a-fA-F-]{36})\s*$/m.exec(source)?.[1];
		const block = new BitwardenBlock(el, this, id ?? null);
		ctx.addChild(block);
	}
}

/** Rendered `bitwarden` code block. Shows secrets only while unlocked, masked, with copy buttons. */
class BitwardenBlock extends MarkdownRenderChild {
	private totpTimer: number | null = null;

	constructor(
		containerEl: HTMLElement,
		private readonly plugin: BitwardenPlugin,
		private readonly id: string | null,
	) {
		super(containerEl);
	}

	onload(): void {
		this.plugin.registerBlock(this);
		this.render();
	}

	onunload(): void {
		this.plugin.unregisterBlock(this);
		this.stopTotp();
	}

	private stopTotp(): void {
		if (this.totpTimer !== null) window.clearInterval(this.totpTimer);
		this.totpTimer = null;
	}

	render(): void {
		this.stopTotp();
		const el = this.containerEl;
		el.empty();
		const card = el.createDiv({ cls: "bitwarden-eu-card" });
		if (!this.id) {
			card.createDiv({ text: "Blocco bitwarden senza “id: …” valido", cls: "bitwarden-eu-muted" });
			return;
		}
		if (!this.plugin.isUnlocked()) {
			const row = card.createDiv({ cls: "bitwarden-eu-row" });
			row.createSpan({ text: "🔒 Vault Bitwarden bloccato", cls: "bitwarden-eu-muted" });
			const btn = row.createEl("button", { text: "Sblocca" });
			btn.onclick = () => void this.plugin.ensureUnlocked();
			return;
		}
		const item = this.plugin.getItem(this.id);
		if (!item) {
			card.createDiv({ text: "Elemento non trovato nel vault (eliminato o non sincronizzato)", cls: "bitwarden-eu-muted" });
			return;
		}
		const head = card.createDiv({ cls: "bitwarden-eu-row" });
		head.createSpan({ text: item.name, cls: "bitwarden-eu-title bitwarden-eu-value" });
		const edit = head.createEl("button", { text: "Modifica" });
		edit.onclick = () => this.plugin.editItem(item);
		if (item.folder) card.createDiv({ text: item.folder, cls: "bitwarden-eu-muted" });

		for (const choice of fieldChoices(item)) {
			if (choice.kind === "notes") continue;
			const row = card.createDiv({ cls: "bitwarden-eu-row" });
			row.createSpan({ text: choice.label, cls: "bitwarden-eu-label" });
			const valueEl = row.createSpan({ cls: "bitwarden-eu-value" });
			if (choice.kind === "uri") {
				const uri = item.uris[0];
				valueEl.createEl("a", { text: uri, href: uri });
			} else if (choice.kind === "totp") {
				const tick = async () => {
					try {
						const { code, remaining } = await generateTotp(item.totp ?? "");
						valueEl.setText(`${code.slice(0, 3)} ${code.slice(3)}  (${remaining}s)`);
					} catch (e) {
						valueEl.setText(e instanceof Error ? e.message : "TOTP non valido");
						this.stopTotp();
					}
				};
				void tick();
				this.totpTimer = window.setInterval(() => void tick(), 1000);
			} else if (choice.secret) {
				valueEl.setText("••••••••");
			} else {
				void this.plugin.fieldValue(item, choice.kind).then((v) => valueEl.setText(v ?? ""));
			}
			const btn = row.createEl("button", { text: "Copia", cls: "bitwarden-eu-copy" });
			btn.onclick = () => void this.plugin.copyField(item, choice);
		}
	}
}
