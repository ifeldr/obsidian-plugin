# Obsidian plugins

Raccolta dei miei plugin per [Obsidian](https://obsidian.md). Ogni plugin ha la sua cartella in `plugins/`, con un README che spiega come installarlo e usarlo.

## Plugin

| Plugin | Versione | Cosa fa |
| --- | --- | --- |
| [Bitwarden EU](plugins/bitwarden-eu) | 0.3.0 | Legge, crea e modifica le credenziali del vault Bitwarden sul cloud europeo, da Obsidian e dal terminale (`bweu`) |

## Installare un plugin

Serve [Node.js](https://nodejs.org) 20 o superiore.

1. Scarica il repo e compila:

   ```bash
   git clone https://github.com/ifeldr/obsidian-plugin.git
   cd obsidian-plugin
   npm install
   npm run build
   ```

   Per aggiornare in seguito: `git pull && npm install && npm run build`.

2. Copia nella cartella dei plugin del tuo vault i file del plugin (`main.js`, `manifest.json` e `styles.css`). Per esempio, per Bitwarden EU:

   ```bash
   # macOS / Linux
   mkdir -p "<tuo vault>/.obsidian/plugins/bitwarden-eu"
   cp plugins/bitwarden-eu/{main.js,manifest.json,styles.css} "<tuo vault>/.obsidian/plugins/bitwarden-eu/"
   ```

   ```powershell
   # Windows (PowerShell)
   $dest = "<tuo vault>\.obsidian\plugins\bitwarden-eu"
   New-Item -ItemType Directory -Force $dest | Out-Null
   Copy-Item plugins\bitwarden-eu\main.js, plugins\bitwarden-eu\manifest.json, plugins\bitwarden-eu\styles.css $dest
   ```

3. In Obsidian: **Impostazioni → Plugin della community**, disattiva la modalità con restrizioni se è attiva, ricarica l'elenco e attiva il plugin.

I plugin non sono nello store ufficiale di Obsidian, che vuole un repository per ogni plugin.

## Sviluppo

Il repo usa gli npm workspaces: le dipendenze si installano una volta sola dalla radice.

```bash
npm install                              # dipendenze di tutti i plugin
npm run build                            # compila tutti i plugin
npm test                                 # test di tutti i plugin
npm run typecheck                        # controllo TypeScript

npm run build -w plugins/bitwarden-eu    # un solo plugin
npm run dev -w plugins/bitwarden-eu      # ricompila a ogni modifica
```

La CI (`.github/workflows/ci.yml`) esegue typecheck, test e build su ogni pull request e su `main`.

### Struttura

```text
.
├── package.json          # workspaces e script comuni
├── tsconfig.base.json    # configurazione TypeScript condivisa
├── .github/workflows/    # CI
└── plugins/
    └── bitwarden-eu/     # un plugin = una cartella
```

### Aggiungere un nuovo plugin

1. Crea `plugins/<id-plugin>/` con:
   - `manifest.json` (con `id` uguale al nome della cartella)
   - `package.json` con gli script `build`, `test` e `typecheck`
   - `tsconfig.json` che estende `../../tsconfig.base.json`
   - `esbuild.config.mjs`

   Puoi copiare questi file da `plugins/bitwarden-eu` e adattarli.
2. Esegui `npm install` dalla radice.
3. Aggiungi il plugin alla tabella in cima a questo file.

La CI lo compila e lo testa in automatico.
