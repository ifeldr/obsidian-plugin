import { App, PluginSettingTab, Setting } from "obsidian";
import { EU_SERVER, ServerUrls, US_SERVER } from "./api";
import type BitwardenPlugin from "./main";

export type Region = "eu" | "us" | "custom";

export interface BitwardenSettings {
	region: Region;
	customIdentityUrl: string;
	customApiUrl: string;
	email: string;
	clientId: string;
	/** Empty unless the user opts in to storing it. */
	clientSecret: string;
	rememberClientSecret: boolean;
	autoLockMinutes: number;
	clipboardClearSeconds: number;
	deviceId: string;
}

export const DEFAULT_SETTINGS: BitwardenSettings = {
	region: "eu",
	customIdentityUrl: "",
	customApiUrl: "",
	email: "",
	clientId: "",
	clientSecret: "",
	rememberClientSecret: false,
	autoLockMinutes: 15,
	clipboardClearSeconds: 30,
	deviceId: "",
};

export function serverUrls(s: BitwardenSettings): ServerUrls {
	if (s.region === "us") return US_SERVER;
	if (s.region === "custom") {
		return { identity: s.customIdentityUrl.replace(/\/+$/, ""), api: s.customApiUrl.replace(/\/+$/, "") };
	}
	return EU_SERVER;
}

export class BitwardenSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: BitwardenPlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const s = this.plugin.settings;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Server")
			.setDesc("Il cloud europeo è vault.bitwarden.eu. Scegli “personalizzato” per un server self-hosted.")
			.addDropdown((d) =>
				d
					.addOption("eu", "Bitwarden Cloud EU (bitwarden.eu)")
					.addOption("us", "Bitwarden Cloud US (bitwarden.com)")
					.addOption("custom", "Personalizzato")
					.setValue(s.region)
					.onChange(async (v) => {
						s.region = v as Region;
						await this.plugin.saveSettings();
						this.display();
					}),
			);

		if (s.region === "custom") {
			new Setting(containerEl).setName("URL identity").addText((t) =>
				t
					.setPlaceholder("https://vault.example.com/identity")
					.setValue(s.customIdentityUrl)
					.onChange(async (v) => {
						s.customIdentityUrl = v.trim();
						await this.plugin.saveSettings();
					}),
			);
			new Setting(containerEl).setName("URL API").addText((t) =>
				t
					.setPlaceholder("https://vault.example.com/api")
					.setValue(s.customApiUrl)
					.onChange(async (v) => {
						s.customApiUrl = v.trim();
						await this.plugin.saveSettings();
					}),
			);
		}

		new Setting(containerEl)
			.setName("Email dell'account")
			.setDesc("Serve per derivare la chiave dalla master password.")
			.addText((t) =>
				t.setValue(s.email).onChange(async (v) => {
					s.email = v.trim();
					await this.plugin.saveSettings();
				}),
			);

		const apiKeyDesc = createFragment((f) => {
			f.appendText("Dalla web app: Impostazioni → Sicurezza → Chiavi → Visualizza chiave API (");
			f.createEl("a", { text: "guida", href: "https://bitwarden.com/help/personal-api-key/" });
			f.appendText(").");
		});

		new Setting(containerEl)
			.setName("client_id")
			.setDesc(apiKeyDesc)
			.addText((t) =>
				t
					.setPlaceholder("user.xxxxxxxx-xxxx-…")
					.setValue(s.clientId)
					.onChange(async (v) => {
						s.clientId = v.trim();
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Ricorda client_secret")
			.setDesc(
				"Se attivo, il client_secret viene salvato in chiaro nel file data.json del plugin (dentro il vault Obsidian, quindi anche nei backup e nella sincronizzazione). Se disattivo, viene chiesto a ogni sblocco.",
			)
			.addToggle((t) =>
				t.setValue(s.rememberClientSecret).onChange(async (v) => {
					s.rememberClientSecret = v;
					if (!v) s.clientSecret = "";
					await this.plugin.saveSettings();
					this.display();
				}),
			);

		if (s.rememberClientSecret) {
			new Setting(containerEl).setName("client_secret").addText((t) => {
				t.inputEl.type = "password";
				t.setValue(s.clientSecret).onChange(async (v) => {
					s.clientSecret = v.trim();
					await this.plugin.saveSettings();
				});
			});
		}

		new Setting(containerEl)
			.setName("Blocco automatico (minuti)")
			.setDesc("Il vault decrittato resta solo in memoria e viene cancellato dopo questo tempo di inattività. 0 = mai.")
			.addText((t) =>
				t.setValue(String(s.autoLockMinutes)).onChange(async (v) => {
					const n = Number(v);
					if (Number.isFinite(n) && n >= 0) {
						s.autoLockMinutes = n;
						await this.plugin.saveSettings();
						this.plugin.touch();
					}
				}),
			);

		new Setting(containerEl)
			.setName("Pulizia appunti (secondi)")
			.setDesc("Dopo aver copiato un segreto, gli appunti vengono svuotati dopo questo tempo. 0 = mai.")
			.addText((t) =>
				t.setValue(String(s.clipboardClearSeconds)).onChange(async (v) => {
					const n = Number(v);
					if (Number.isFinite(n) && n >= 0) {
						s.clipboardClearSeconds = n;
						await this.plugin.saveSettings();
					}
				}),
			);
	}
}
