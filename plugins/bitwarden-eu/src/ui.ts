import { App, FuzzySuggestModal, Modal, Setting, SuggestModal } from "obsidian";
import { CipherType, Folder, VaultItem } from "./vault";
import { ItemDraft, generatePassword } from "./writer";

export class UnlockModal extends Modal {
	private password = "";
	private secret = "";
	private submitted = false;

	constructor(
		app: App,
		private readonly email: string,
		private readonly askSecret: boolean,
		private readonly onSubmit: (password: string, secret: string) => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		this.titleEl.setText("Sblocca Bitwarden");
		contentEl.createEl("p", { text: `Account: ${this.email}` });

		if (this.askSecret) {
			new Setting(contentEl).setName("client_secret").addText((t) => {
				t.inputEl.type = "password";
				t.inputEl.autocomplete = "off";
				t.onChange((v) => (this.secret = v));
			});
		}
		new Setting(contentEl).setName("Master password").addText((t) => {
			t.inputEl.type = "password";
			t.inputEl.autocomplete = "off";
			t.onChange((v) => (this.password = v));
			t.inputEl.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					this.submit();
				}
			});
			window.setTimeout(() => t.inputEl.focus(), 0);
		});
		new Setting(contentEl).addButton((b) => b.setButtonText("Sblocca").setCta().onClick(() => this.submit()));
	}

	private submit(): void {
		if (this.submitted || !this.password) return;
		this.submitted = true;
		const { password, secret } = this;
		this.password = "";
		this.secret = "";
		this.close();
		this.onSubmit(password, secret);
	}

	onClose(): void {
		this.password = "";
		this.secret = "";
		this.contentEl.empty();
	}
}

export function describeItem(item: VaultItem): string {
	const extra = item.username ?? item.uris[0] ?? "";
	return extra ? `${item.name} — ${extra}` : item.name;
}

export class ItemSuggestModal extends FuzzySuggestModal<VaultItem> {
	constructor(
		app: App,
		private readonly items: VaultItem[],
		private readonly onPick: (item: VaultItem) => void,
		placeholder = "Cerca nel vault Bitwarden…",
	) {
		super(app);
		this.setPlaceholder(placeholder);
	}

	getItems(): VaultItem[] {
		return this.items;
	}

	getItemText(item: VaultItem): string {
		return [item.name, item.username ?? "", item.folder ?? "", ...item.uris].join(" ");
	}

	renderSuggestion(match: { item: VaultItem }, el: HTMLElement): void {
		const item = match.item;
		el.createDiv({ text: item.name });
		const sub = [item.username, item.folder, item.uris[0]].filter(Boolean).join(" · ");
		if (sub) el.createEl("small", { text: sub, cls: "bitwarden-eu-muted" });
	}

	onChooseItem(item: VaultItem): void {
		this.onPick(item);
	}
}

export type FieldKind = "username" | "password" | "totp" | "uri" | "notes" | "cardNumber" | "cardCode" | `custom:${number}`;

export interface FieldChoice {
	kind: FieldKind;
	label: string;
	secret: boolean;
}

export function fieldChoices(item: VaultItem): FieldChoice[] {
	const out: FieldChoice[] = [];
	if (item.username) out.push({ kind: "username", label: item.type === CipherType.Card ? "Titolare" : "Username", secret: false });
	if (item.password) out.push({ kind: "password", label: "Password", secret: true });
	if (item.totp) out.push({ kind: "totp", label: "Codice TOTP", secret: true });
	if (item.cardNumber) out.push({ kind: "cardNumber", label: "Numero carta", secret: true });
	if (item.cardCode) out.push({ kind: "cardCode", label: "CVV", secret: true });
	if (item.uris.length) out.push({ kind: "uri", label: "URL", secret: false });
	if (item.notes) out.push({ kind: "notes", label: "Note", secret: false });
	item.fields.forEach((f, i) => out.push({ kind: `custom:${i}`, label: `Campo: ${f.name}`, secret: f.hidden }));
	return out;
}

export class FieldSuggestModal extends SuggestModal<FieldChoice> {
	constructor(
		app: App,
		private readonly choices: FieldChoice[],
		private readonly onPick: (c: FieldChoice) => void,
	) {
		super(app);
		this.setPlaceholder("Quale campo?");
	}

	getSuggestions(query: string): FieldChoice[] {
		const q = query.toLowerCase();
		return this.choices.filter((c) => c.label.toLowerCase().includes(q));
	}

	renderSuggestion(c: FieldChoice, el: HTMLElement): void {
		el.setText(c.label);
	}

	onChooseSuggestion(c: FieldChoice): void {
		this.onPick(c);
	}
}

export interface EditCallbacks {
	save: (draft: ItemDraft, newFolderName: string | null) => Promise<void>;
	trash?: () => Promise<void>;
}

const NEW_FOLDER = "__new__";

/** Create or edit a login / secure note. Stays open and shows the error if saving fails. */
export class ItemEditModal extends Modal {
	private newFolderName = "";
	private busy = false;
	private errorEl!: HTMLElement;

	constructor(
		app: App,
		private readonly draft: ItemDraft,
		private readonly folders: Folder[],
		private readonly isNew: boolean,
		private readonly cb: EditCallbacks,
	) {
		super(app);
	}

	onOpen(): void {
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		const d = this.draft;
		contentEl.empty();
		contentEl.addClass("bitwarden-eu-edit");
		this.titleEl.setText(this.isNew ? "Nuovo elemento Bitwarden" : `Modifica “${d.name}”`);
		const isLogin = d.type === CipherType.Login;

		if (this.isNew) {
			new Setting(contentEl).setName("Tipo").addDropdown((dd) =>
				dd
					.addOption(String(CipherType.Login), "Login")
					.addOption(String(CipherType.SecureNote), "Nota sicura")
					.setValue(String(d.type))
					.onChange((v) => {
						d.type = Number(v) as CipherType;
						this.render();
					}),
			);
		} else if (!isLogin) {
			contentEl.createEl("p", {
				text: "Per questo tipo di elemento puoi modificare nome, cartella, preferito e note; gli altri campi restano invariati.",
				cls: "bitwarden-eu-muted",
			});
		}

		new Setting(contentEl).setName("Nome").addText((t) => {
			t.setValue(d.name).onChange((v) => (d.name = v));
			if (this.isNew) window.setTimeout(() => t.inputEl.focus(), 0);
		});

		new Setting(contentEl).setName("Cartella").addDropdown((dd) => {
			dd.addOption("", "Nessuna cartella");
			for (const f of this.folders) dd.addOption(f.id, f.name);
			dd.addOption(NEW_FOLDER, "Nuova cartella…");
			dd.setValue(d.folderId ?? "").onChange((v) => {
				d.folderId = v === "" || v === NEW_FOLDER ? null : v;
				newFolder.settingEl.toggle(v === NEW_FOLDER);
				if (v !== NEW_FOLDER) this.newFolderName = "";
			});
		});
		const newFolder = new Setting(contentEl).setName("Nome nuova cartella").addText((t) => t.onChange((v) => (this.newFolderName = v)));
		newFolder.settingEl.hide();

		new Setting(contentEl).setName("Preferito").addToggle((t) => t.setValue(d.favorite).onChange((v) => (d.favorite = v)));

		if (isLogin) {
			new Setting(contentEl).setName("Username").addText((t) => {
				t.inputEl.autocomplete = "off";
				t.setValue(d.username).onChange((v) => (d.username = v));
			});

			let pwInput: HTMLInputElement;
			new Setting(contentEl)
				.setName("Password")
				.addText((t) => {
					pwInput = t.inputEl;
					t.inputEl.type = "password";
					t.inputEl.autocomplete = "new-password";
					t.setValue(d.password).onChange((v) => (d.password = v));
				})
				.addExtraButton((b) =>
					b
						.setIcon("eye")
						.setTooltip("Mostra/nascondi")
						.onClick(() => (pwInput.type = pwInput.type === "password" ? "text" : "password")),
				)
				.addExtraButton((b) =>
					b
						.setIcon("dice")
						.setTooltip("Genera password")
						.onClick(() => {
							d.password = generatePassword();
							pwInput.value = d.password;
							pwInput.type = "text";
						}),
				);

			new Setting(contentEl)
				.setName("Chiave TOTP")
				.setDesc("Segreto base32 o URI otpauth://")
				.addText((t) => {
					t.inputEl.autocomplete = "off";
					t.setValue(d.totp).onChange((v) => (d.totp = v.trim()));
				});

			new Setting(contentEl)
				.setName("URL")
				.setDesc("Uno per riga")
				.addTextArea((t) => {
					t.inputEl.rows = 2;
					t.setValue(d.uris.join("\n")).onChange(
						(v) =>
							(d.uris = v
								.split("\n")
								.map((s) => s.trim())
								.filter(Boolean)),
					);
				});
		}

		new Setting(contentEl).setName("Note").addTextArea((t) => {
			t.inputEl.rows = 4;
			t.setValue(d.notes).onChange((v) => (d.notes = v));
		});

		this.errorEl = contentEl.createDiv({ cls: "bitwarden-eu-error" });

		const buttons = new Setting(contentEl);
		if (this.cb.trash) {
			let armed = false;
			buttons.addButton((b) =>
				b
					.setButtonText("Sposta nel cestino")
					.setWarning()
					.onClick(async () => {
						if (!armed) {
							armed = true;
							b.setButtonText("Conferma: sposta nel cestino");
							return;
						}
						await this.run(() => this.cb.trash!());
					}),
			);
		}
		buttons.addButton((b) => b.setButtonText("Annulla").onClick(() => this.close()));
		buttons.addButton((b) =>
			b
				.setButtonText("Salva")
				.setCta()
				.onClick(() => this.run(() => this.cb.save(d, this.newFolderName.trim() || null))),
		);
	}

	private async run(action: () => Promise<void>): Promise<void> {
		if (this.busy) return;
		if (!this.draft.name.trim()) {
			this.errorEl.setText("Il nome è obbligatorio");
			return;
		}
		this.busy = true;
		this.errorEl.setText("Salvataggio…");
		try {
			await action();
			this.close();
		} catch (e) {
			this.errorEl.setText(e instanceof Error ? e.message : String(e));
		} finally {
			this.busy = false;
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
