# Obsidian plugins

Monorepo con i plugin Obsidian di Lorenzo. Ogni plugin vive nella propria cartella sotto `plugins/` ed è un pacchetto npm indipendente (npm workspaces).

| Plugin | Cartella | Descrizione |
| --- | --- | --- |
| Bitwarden EU | [`plugins/bitwarden-eu`](plugins/bitwarden-eu) | Legge, crea e modifica le credenziali del vault Bitwarden (cloud europeo) da Obsidian e dal terminale (`bweu`) |

## Comandi

```bash
npm install          # installa le dipendenze di tutti i plugin
npm run build        # compila tutti i plugin (main.js in ogni cartella)
npm test             # test di tutti i plugin
npm run typecheck    # controllo TypeScript

npm run build -w plugins/bitwarden-eu   # un solo plugin
npm run dev -w plugins/bitwarden-eu     # build in watch mode
```

## Aggiungere un nuovo plugin

1. Crea `plugins/<id-plugin>/` con `manifest.json`, `package.json` (con gli script `build`, `test`, `typecheck`), `tsconfig.json` che estende `../../tsconfig.base.json` ed `esbuild.config.mjs` (puoi copiarli da `plugins/bitwarden-eu`).
2. Esegui `npm install` dalla radice.
3. La CI (`.github/workflows/ci.yml`) compila e testa automaticamente tutti i plugin.

## Installare un plugin in Obsidian

Dopo `npm run build`, copia `main.js`, `manifest.json` e `styles.css` (se presente) della cartella del plugin in `<tuo vault>/.obsidian/plugins/<id-plugin>/`, poi attivalo in Impostazioni → Plugin della community.
