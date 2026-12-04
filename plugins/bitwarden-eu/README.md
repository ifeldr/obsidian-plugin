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
- **Blocco automatico** dopo 15 minuti di inattività (configurabile), blocco manuale dalla barra di stato (🔒/🔓).

Funziona anche su Obsidian mobile.

## Configurazione

1. Nella web app [vault.bitwarden.eu](https://vault.bitwarden.eu): **Impostazioni → Sicurezza → Chiavi → Visualizza chiave API**. Ti servono `client_id` e `client_secret` ([guida ufficiale](https://bitwarden.com/help/personal-api-key/)).
2. In Obsidian, impostazioni del plugin: server *Bitwarden Cloud EU* (predefinito), email dell'account e `client_id`.
3. Decidi se salvare il `client_secret` (opzione *Ricorda client_secret*, disattiva di default). Se lo salvi finisce in chiaro in `.obsidian/plugins/bitwarden-eu/data.json`, quindi anche nei backup e in Obsidian Sync/iCloud/git del vault.
4. Esegui *Bitwarden EU: Sblocca vault* e inserisci la master password.

## Sicurezza

- La master password non viene mai salvata: serve solo a derivare la chiave (PBKDF2-SHA256 o Argon2id, come configurato nel tuo account) e viene scartata subito.
- Il vault decrittato resta solo in memoria e viene cancellato al blocco, alla chiusura di Obsidian o alla disattivazione del plugin.
- La chiave API permette di scaricare il vault **cifrato**: senza master password non si leggono i dati. Se pensi che sia stata esposta, ruotala dalla web app.
- Accesso in sola lettura: il plugin non modifica il vault.

## Limiti attuali

- Sola lettura (nessuna creazione o modifica di elementi).
- Per vedere modifiche fatte altrove serve *Sincronizza vault*, che richiede di nuovo la master password (la chiave non viene tenuta tra una sessione e l'altra).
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
| `src/session.ts` | Flusso completo di sblocco |
| `src/totp.ts` | Generazione TOTP (RFC 6238) |
| `src/main.ts`, `src/ui.ts`, `src/settings.ts` | Comandi, modali, scheda nel blocco `bitwarden`, impostazioni |

I test (`test/`) cifrano dati nel formato Bitwarden con il modulo `node:crypto`, in modo indipendente dal codice del plugin, e verificano che il plugin li decritti correttamente.
