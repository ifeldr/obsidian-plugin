# Bitwarden EU per Obsidian

Usa il tuo vault [Bitwarden](https://bitwarden.com) sul **cloud europeo** (`vault.bitwarden.eu`) da Obsidian e dal terminale: cerca e copia credenziali, inseriscile nelle note, crea e modifica elementi.

Il plugin parla direttamente con i server Bitwarden EU e cifra e decifra tutto sul tuo dispositivo, come le app ufficiali: le password non passano da nessun altro servizio. Funziona su desktop e su mobile.

- [Installazione](#installazione)
- [Configurazione](#configurazione)
- [Uso in Obsidian](#uso-in-obsidian)
- [Uso da terminale: `bweu`](#uso-da-terminale-bweu)
- [Sicurezza](#sicurezza)
- [Limiti](#limiti)
- [Sviluppo](#sviluppo)

## Installazione

Segui i passi nel [README principale](../../README.md#installare-un-plugin): compili il repo e copi `main.js`, `manifest.json` e `styles.css` in `<tuo vault>/.obsidian/plugins/bitwarden-eu/`, poi attivi **Bitwarden EU** in *Impostazioni → Plugin della community*.

## Configurazione

### 1. Prendi la chiave API

Nella web app [vault.bitwarden.eu](https://vault.bitwarden.eu): **Impostazioni → Sicurezza → Chiavi → Visualizza chiave API**. Ti servono `client_id` e `client_secret` ([guida di Bitwarden](https://bitwarden.com/help/personal-api-key/)).

### 2. Impostazioni del plugin

| Impostazione | Default | Note |
| --- | --- | --- |
| Server | Bitwarden Cloud EU | Si può scegliere anche il cloud US o un server self-hosted (URL identity e URL API) |
| Email dell'account | | Serve per derivare la chiave dalla master password |
| client_id | | Inizia con `user.` |
| Ricorda client_secret | disattivo | Se attivo, il `client_secret` viene salvato **in chiaro** in `.obsidian/plugins/bitwarden-eu/data.json`, quindi anche nei backup e nella sincronizzazione del vault. Se disattivo, viene chiesto a ogni sblocco |
| Blocco automatico (minuti) | 15 | Dopo questo tempo di inattività il vault si blocca. `0` = mai |
| Pulizia appunti (secondi) | 30 | Dopo aver copiato un segreto, gli appunti vengono svuotati. `0` = mai |

### 3. Sblocca

Esegui il comando **Bitwarden EU: Sblocca vault** (oppure clic su 🔒 Bitwarden nella barra di stato) e inserisci la master password.

## Uso in Obsidian

Tutti i comandi sono nella palette (`Ctrl/Cmd + P`) con il prefisso **Bitwarden EU:**. Se il vault è bloccato, il comando chiede prima la master password.

### Leggere

| Comando | Cosa fa |
| --- | --- |
| Cerca e copia negli appunti | Cerchi un elemento e scegli cosa copiare: username, password, codice TOTP, URL, note, campi personalizzati, numero carta o CVV. Si apre anche dall'icona chiave nella barra laterale |
| Inserisci scheda credenziale (blocco bitwarden) | Inserisce nella nota una scheda collegata all'elemento (vedi sotto) |
| Inserisci username | Scrive lo username nella posizione del cursore |
| Inserisci link al sito | Scrive `[Nome](https://…)` |
| Inserisci codice TOTP corrente | Scrive il codice a 6 cifre valido in questo momento |
| Inserisci password in chiaro nella nota | Scrive la password nel testo. Usalo solo se sai cosa fai: la nota la conterrà in chiaro |

### Scheda credenziale

Nella nota viene salvato solo l'id dell'elemento, mai un segreto:

````markdown
```bitwarden
id: 3f1c2a9e-....
# Posta — lorenzo
```
````

In modalità lettura diventa una scheda con username, password mascherata, codice TOTP che si aggiorna da solo, URL, pulsanti **Copia** e **Modifica**. Se il vault è bloccato la scheda mostra un pulsante **Sblocca**.

### Scrivere

| Comando | Cosa fa |
| --- | --- |
| Nuovo elemento | Crea un login (nome, username, password, TOTP, URL, note, cartella, preferito) o una nota sicura. Il pulsante 🎲 genera una password casuale di 20 caratteri. Nell'elenco delle cartelle c'è anche *Nuova cartella…* |
| Nuovo elemento dalla selezione | Il testo selezionato diventa una nota sicura in Bitwarden e nella nota resta solo la scheda `bitwarden` |
| Modifica o elimina elemento | Apre lo stesso modulo per un elemento esistente (anche dal pulsante *Modifica* nella scheda). **Sposta nel cestino** chiede conferma con un secondo clic; l'elemento si può ripristinare dalla web app per 30 giorni |

Quando cambi una password, quella vecchia finisce nella cronologia password dell'elemento. Se l'elemento è stato modificato altrove dopo l'ultima sincronizzazione, il salvataggio viene rifiutato: esegui **Sincronizza vault** e riprova.

### Blocco e sincronizzazione

| Comando | Cosa fa |
| --- | --- |
| Sblocca vault / Blocca vault | Anche con un clic su 🔒/🔓 Bitwarden nella barra di stato |
| Sincronizza vault | Scarica le modifiche fatte altrove. Non chiede la master password finché il vault è sbloccato |

## Uso da terminale: `bweu`

`bweu` è un comando con le stesse funzioni del plugin, utile negli script e con Claude Code. Usa lo stesso codice del plugin.

### Installazione

Dalla cartella del repo, dopo aver compilato (vedi [README principale](../../README.md#installare-un-plugin)):

```bash
npm install -g ./plugins/bitwarden-eu
bweu --version
```

Per aggiornarlo: `git pull && npm install && npm run build`. Il comando installato punta già alla cartella del repo, quindi non serve reinstallarlo.

### Configurazione e sblocco

```bash
bweu config --email tua@email.eu --client-id user.xxxxxxxx-xxxx-…
```

Poi sblocca il vault. Ti verranno chiesti `client_secret` e master password:

```bash
# bash / zsh
eval "$(bweu unlock)"
```

```powershell
# PowerShell
$env:BWEU_SESSION = bweu unlock --raw
```

Lo sblocco vale per quella finestra del terminale: `bweu unlock` salva la sessione **cifrata** in `~/.config/bitwarden-eu/` (su Windows `%APPDATA%\bitwarden-eu`) e la chiave per decifrarla resta solo nella variabile `BWEU_SESSION`. Chiudendo il terminale la chiave sparisce; `bweu lock` cancella anche il file.

Negli script puoi evitare le domande con la variabile `BW_CLIENTSECRET` e l'opzione `--passwordenv NOME_VARIABILE` o `--passwordfile FILE`.

### Comandi

| Comando | Cosa fa |
| --- | --- |
| `bweu list [--search TESTO] [--folder NOME]` | Elenca gli elementi, senza segreti |
| `bweu get <campo> <elemento>` | Stampa un campo: `username`, `password`, `totp`, `uri`, `notes`, `field:NOME` o `item` (tutto l'elemento in JSON) |
| `bweu create login --name N [opzioni]` | Crea un login |
| `bweu create note --name N [--notes TESTO]` | Crea una nota sicura |
| `bweu edit <elemento> [opzioni]` | Modifica un elemento; cambia solo i campi indicati |
| `bweu delete <elemento>` | Sposta nel cestino (ripristinabile per 30 giorni) |
| `bweu folders` | Elenca le cartelle |
| `bweu generate [--length N] [--no-symbols]` | Genera una password |
| `bweu status` / `bweu lock` | Stato della sessione / blocco |
| `bweu config` | Mostra o cambia la configurazione |

`<elemento>` può essere l'id, il nome esatto o un testo che individua un solo elemento (nome, username, cartella o URL). Se corrisponde a più elementi, `bweu` elenca gli id tra cui scegliere.

Opzioni di `create` ed `edit`: `--name`, `--username`, `--password` (oppure `--generate` con `--length`), `--totp`, `--uri` (ripetibile), `--notes`, `--folder` (la crea se non esiste), `--favorite`, `--unfavorite`, `--no-folder`. Con `--notes -` o `--password -` il valore viene letto dallo standard input.

Tutti i comandi accettano `--json`. In caso di errore `bweu` esce con codice 1 e scrive il messaggio su stderr. `bweu --help` mostra l'elenco completo.

Esempi:

```bash
bweu list --search banca
bweu get password "Posta"
bweu get totp github.com
bweu create login --name "Forum" --username lorenzo --generate --uri https://forum.example.eu --folder Siti
bweu edit "Forum" --password "nuova" --favorite
bweu create note --name "Codici di recupero" --notes - < codici.txt
bweu delete "Forum"
```

### Con Claude Code

Sblocca il vault in un terminale e avvia `claude` da quello stesso terminale: Claude Code eredita `BWEU_SESSION` e può usare `bweu` senza conoscere la master password. Tieni presente che potrà leggere le password con `bweu get password`: chiedigli di domandarti conferma prima di mostrarle o modificarle.

## Sicurezza

- La **master password** non viene mai salvata, né dal plugin né da `bweu`: serve solo a derivare la chiave (PBKDF2-SHA256 o Argon2id, come impostato nel tuo account).
- In **Obsidian**, vault decrittato e chiavi restano solo in memoria e vengono cancellati al blocco, alla chiusura di Obsidian o alla disattivazione del plugin. Finché il vault è sbloccato resta in memoria anche il `client_secret`, per rinnovare l'accesso.
- Con **`bweu`**, su disco c'è solo la configurazione (server, email, `client_id`) in chiaro; la sessione è cifrata con la chiave in `BWEU_SESSION`.
- Le **modifiche** vengono cifrate sul dispositivo (AES-256-CBC + HMAC-SHA256) con la chiave dell'elemento, dell'organizzazione o dell'account: al server arrivano solo dati cifrati. Vengono ricifrati solo i campi cambiati, il resto (campi personalizzati, passkey, allegati, carte, identità) resta identico.
- La **chiave API** permette di scaricare il vault cifrato ma non di leggerlo senza master password. Se pensi che sia stata esposta, ruotala dalla web app.

## Limiti

- Si creano solo login e note sicure, e solo nel vault personale. Gli elementi delle organizzazioni si possono modificare se hai i permessi.
- Di carte, identità e chiavi SSH si modificano solo nome, cartella, preferito e note.
- I campi personalizzati si leggono ma non si modificano.
- Codici Steam Guard non supportati.
- Account senza master password (login SSO o Key Connector) non supportati.

## Sviluppo

```bash
npm install                            # dalla radice del repo
npm run dev -w plugins/bitwarden-eu    # ricompila plugin e bweu a ogni modifica
npm test -w plugins/bitwarden-eu
```

| File | Contenuto |
| --- | --- |
| `src/api.ts` | Client HTTP minimale (login con chiave API, sync, creazione, modifica, cestino) e URL EU/US |
| `src/crypto.ts` | KDF, HKDF, cifratura AES-CBC+HMAC e RSA-OAEP con WebCrypto |
| `src/vault.ts` | Decrittazione di elementi personali, di organizzazione e con chiave propria |
| `src/writer.ts` | Richieste cifrate di creazione e modifica, generatore di password |
| `src/session.ts` | Sblocco e sessione: token, sincronizzazione, scrittura |
| `src/totp.ts` | Codici TOTP (RFC 6238) |
| `src/main.ts`, `src/ui.ts`, `src/settings.ts` | Plugin Obsidian: comandi, finestre, scheda `bitwarden`, impostazioni |
| `src/cli/` | Comando `bweu` |

I test in `test/` cifrano i dati nel formato Bitwarden con `node:crypto`, indipendentemente dal codice del plugin, e usano un server Bitwarden finto per verificare lettura e scrittura. `test/cli.test.ts` avvia `bweu` come processo separato e prova ogni comando.
