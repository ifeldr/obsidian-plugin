import { App, FuzzySuggestModal, Modal, Setting, SuggestModal } from "obsidian";
import { CipherType, VaultItem } from "./vault";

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
