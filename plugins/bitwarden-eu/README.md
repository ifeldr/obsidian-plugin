# Bitwarden EU per Obsidian

Collega Obsidian al tuo vault Bitwarden ospitato sul **cloud europeo** (`vault.bitwarden.eu`). Il plugin parla direttamente con le API Bitwarden EU (`identity.bitwarden.eu` e `api.bitwarden.eu`) e decritta il vault in locale: le password non passano da nessun altro servizio.

## Cosa fa

- **Cerca e copia** (icona chiave nella barra laterale o comando): cerchi un elemento e copi username, password, codice TOTP, URL, campi personalizzati o dati della carta. Gli appunti vengono svuotati dopo 30 secondi (configurabile).
- **Scheda credenziale nella nota**: il comando *Inserisci scheda credenziale* scrive nella nota solo l'id dell'elemento:

  ````markdown
  ```bitwarden
  id: 3f1c2a9e-....
  # Posta — lorenzo
  ```
  ````

  In lettura diventa una scheda con username, password mascherata, codice TOTP che si aggiorna e pulsanti *Copia*. Se il vault è bloccato mostra il pulsante *Sblocca*. Nessun segreto viene salvato nel file.
- **Inserimento diretto**: username, link al sito, codice TOTP corrente o (se proprio serve) la password in chiaro nella posizione del cursore.
- **Scrittura nel vault**:
  - *Nuovo elemento*: crea un login (username, password con generatore, TOTP, URL, note, cartella, preferito) o una nota sicura. Puoi anche creare una cartella nuova al volo.
  - *Nuovo elemento dalla selezione*: il testo selezionato nella nota diventa una nota sicura in Bitwarden e al suo posto viene inserita la scheda `bitwarden`.
  - *Modifica o elimina elemento* (o il pulsante *Modifica* nella scheda): cambi i campi e salvi; *Sposta nel cestino* (con conferma) lo manda nel cestino di Bitwarden, da cui puoi ripristinarlo dalla web app per 30 giorni.
  - Quando cambi una password, quella vecchia finisce nella cronologia password dell'elemento, come nelle app ufficiali.
  - Se l'elemento è stato modificato altrove dopo l'ultima sincronizzazione, il salvataggio viene rifiutato: esegui *Sincronizza vault* e riprova.
- **Blocco automatico** dopo 15 minuti di inattività (configurabile), blocco manuale dalla barra di stato (🔒/🔓).

Funziona anche su Obsidian mobile.

## Configurazione

1. Nella web app [vault.bitwarden.eu](https://vault.bitwarden.eu): **Impostazioni → Sicurezza → Chiavi → Visualizza chiave API**. Ti servono `client_id` e `client_secret` ([guida ufficiale](https://bitwarden.com/help/personal-api-key/)).
2. In Obsidian, impostazioni del plugin: server *Bitwarden Cloud EU* (predefinito), email dell'account e `client_id`.
3. Decidi se salvare il `client_secret` (opzione *Ricorda client_secret*, disattiva di default). Se lo salvi finisce in chiaro in `.obsidian/plugins/bitwarden-eu/data.json`, quindi anche nei backup e in Obsidian Sync/iCloud/git del vault.
4. Esegui *Bitwarden EU: Sblocca vault* e inserisci la master password.

## Da terminale: `bweu`

Lo stesso codice del plugin è disponibile come comando `bweu`, con le stesse funzioni di lettura e scrittura. Serve Node.js 20 o superiore.

### Installazione

```bash
git clone https://github.com/ifeldr/obsidian-plugin.git   # oppure git pull se l'hai già
cd obsidian-plugin
npm install
npm run build
npm install -g ./plugins/bitwarden-eu
bweu --help
```

### Primo accesso

```bash
bweu config --email tua@email.eu --client-id user.xxxxxxxx-xxxx-…
eval "$(bweu unlock)"                 # bash/zsh: chiede client_secret e master password
# PowerShell: $env:BWEU_SESSION = bweu unlock --raw
```

`bweu unlock` salva la sessione cifrata in `~/.config/bitwarden-eu/session.json` (su Windows in `%APPDATA%\bitwarden-eu`) e stampa la chiave per decifrarla, che vive solo nella variabile `BWEU_SESSION` della shell. Sul disco non finisce nulla in chiaro: né master password, né `client_secret`, né chiavi. Chiudendo la shell la chiave sparisce; `bweu lock` cancella anche il file.

Per gli script si può evitare il prompt con `BW_CLIENTSECRET` e `--passwordenv NOME_VARIABILE` o `--passwordfile FILE`.

### Comandi

```bash
bweu list                                  # tutti gli elementi (senza segreti)
bweu list --search banca --json
bweu get password "Posta"                  # id, nome esatto o testo che individua un solo elemento
bweu get totp github.com
bweu get item <id>                         # tutto l'elemento in JSON
bweu get field:PIN "Banca"                 # campo personalizzato

bweu create login --name "Forum" --username lorenzo --generate --uri https://forum.example.eu --folder Siti
bweu create note --name "Codici di recupero" --notes - < codici.txt
bweu edit "Forum" --password "nuova" --favorite
bweu delete "Forum"                        # nel cestino, ripristinabile per 30 giorni

bweu folders
bweu generate --length 24
bweu status
bweu lock
```

Tutti i comandi accettano `--json`. Gli errori escono con codice 1 e un messaggio su stderr; se un nome corrisponde a più elementi, `bweu` elenca gli id tra cui scegliere.

### Con Claude Code o altri agenti

Sblocca il vault nella tua shell e avvia l'agente da quella stessa shell: erediterà `BWEU_SESSION` e potrà usare `bweu` senza mai vedere la master password. Ricorda che potrà comunque leggere le password con `bweu get password`, quindi digli di chiederti conferma prima di mostrarle o modificarle.

## Sicurezza

- La master password non viene mai salvata: serve solo a derivare la chiave (PBKDF2-SHA256 o Argon2id, come configurato nel tuo account) e viene scartata subito.
- Il vault decrittato e le chiavi restano solo in memoria e vengono cancellati al blocco, alla chiusura di Obsidian o alla disattivazione del plugin. Finché il vault è sbloccato resta in memoria anche il `client_secret`, per rinnovare l'accesso senza chiederlo di nuovo.
- Ogni modifica viene cifrata in locale (AES-256-CBC + HMAC-SHA256) con la chiave dell'elemento, dell'organizzazione o dell'account, esattamente come fanno le app ufficiali: al server arrivano solo dati cifrati.
- Quando modifichi un elemento, il plugin ricifra solo i campi cambiati e rimanda invariato tutto il resto (campi personalizzati, passkey, allegati, dati di carte e identità).
- La chiave API permette di scaricare il vault **cifrato**: senza master password non si leggono i dati. Se pensi che sia stata esposta, ruotala dalla web app.

## Limiti attuali

- Si creano solo login e note sicure, e solo nel vault personale (non in un'organizzazione). Gli elementi delle organizzazioni si possono modificare se hai i permessi.
- Di carte, identità e chiavi SSH si modificano solo nome, cartella, preferito e note; i campi personalizzati si leggono ma non si modificano.
- Le modifiche fatte altrove compaiono dopo *Sincronizza vault* (non serve la master password finché il vault è sbloccato).
- Codici Steam Guard non supportati.
- Account con login SSO o Key Connector (senza master password) non supportati.

## Sviluppo

```bash
npm install                      # dalla radice del repo
npm run dev -w plugins/bitwarden-eu
npm test -w plugins/bitwarden-eu
```

Struttura del codice:

| File | Contenuto |
| --- | --- |
| `src/api.ts` | Client HTTP minimale (login con chiave API, prelogin, sync) e URL EU/US |
| `src/crypto.ts` | KDF, HKDF, EncString AES-CBC+HMAC e RSA-OAEP con WebCrypto |
| `src/vault.ts` | Decrittazione di elementi personali, di organizzazione e con chiave per-elemento |
| `src/session.ts` | Sblocco e sessione: token, sincronizzazione, creazione, modifica, cestino |
| `src/writer.ts` | Costruzione delle richieste cifrate di creazione/modifica e generatore di password |
| `src/totp.ts` | Generazione TOTP (RFC 6238) |
| `src/cli/` | Comando `bweu`: argomenti, prompt, sessione cifrata su disco |
| `src/main.ts`, `src/ui.ts`, `src/settings.ts` | Comandi, modali, scheda nel blocco `bitwarden`, impostazioni |

I test (`test/`) cifrano dati nel formato Bitwarden con il modulo `node:crypto`, in modo indipendente dal codice del plugin, e verificano che il plugin li decritti correttamente; per la scrittura un server finto decritta con `node:crypto` quello che il plugin invia. `test/cli.test.ts` avvia `bweu` come processo separato contro un server HTTP locale e prova ogni comando.
