# GitHub-Deployment auf Hostinger

Die Action in `.github/workflows/deploy-hostinger.yml` führt bei Pushes auf `main` Tests und danach ein Deployment auf den **Hostinger-Linux-VPS** durch. Unter **Actions → Deploy to Hostinger VPS → Run workflow** kannst du sie auf `main` auch manuell starten. Pull Requests werden getestet und nicht deployt. Für das normale FTP-/Shared-Webhosting ist diese Docker-Anwendung nicht vorgesehen.

Der Workflow überträgt den Repository-Code per SSH/rsync, baut das Docker-App-Image auf dem VPS und aktualisiert App und Caddy. Er wartet auf den Container-Gesundheitscheck und prüft `/api/health` innerhalb des App-Containers. Die öffentliche Domain und ihre HTTPS-Erreichbarkeit werden dadurch noch nicht geprüft. Während des Neustarts können die Website und laufende Browseraktionen kurz unterbrochen werden.

Der SSH-Port ist auf den von dir angegebenen Hostinger-Port **65002** voreingestellt. Eine GitHub-Variable `HOSTINGER_PORT` hat Vorrang: Ein vorhandener Wert `22` muss dort auf `65002` geaendert werden. Fuer einen spaeteren VPS den tatsaechlichen VPS-SSH-Port eintragen. Diese Portkorrektur ermoeglicht noch keinen Docker-Betrieb auf Premium Web Hosting; der Deployment-Teil dieses Workflows setzt weiterhin einen VPS voraus.

## Einmalig auf dem VPS vorbereiten

Docker Engine mit Compose v2, Bash, rsync und die üblichen Linux-Werkzeuge `realpath` und `flock` müssen installiert sein. Der SSH-Benutzer braucht Schreibrechte im Projektordner und Zugriff auf Docker, ohne interaktive sudo-/Passwortabfrage. Für Chromium gelten weiterhin die in der Haupt-README beschriebenen Sandbox-Anforderungen.

Beispiel für einen bereits vorhandenen Benutzer `deploy`:

```sh
sudo install -d -o deploy -g deploy /opt/otto-checkout-tool
sudo usermod -aG docker deploy
```

Danach eine neue SSH-Sitzung öffnen, damit die Gruppenzugehörigkeit aktiv ist. Docker-Zugriff gibt weitreichende Rechte auf dem VPS; verwende einen eigenen Deployment-Schlüssel. Erzeuge ihn lokal, zum Beispiel:

```sh
ssh-keygen -t ed25519 -f hostinger-deploy -C github-actions-hostinger
```

Für diesen Workflow die Passphrase leer lassen. Den **öffentlichen** Schlüssel aus `hostinger-deploy.pub` in `~/.ssh/authorized_keys` des VPS-Benutzers eintragen; der **private** Schlüssel wird als GitHub-Secret hinterlegt. Nicht ins Repository aufnehmen.

Lege vor dem ersten Workflow-Lauf die produktive Datei `/opt/otto-checkout-tool/.env` direkt auf dem VPS an. Nutze `.env.example` als Vorlage, setze die echte Domain/Origin, alle benötigten Schlüssel und `TRUST_PROXY=1`. Den lokalen Wert `HOST=127.0.0.1` und einen lokalen `PLAYWRIGHT_BROWSERS_PATH` nicht in die Container-Konfiguration übernehmen. Zunächst `ALLOW_LIVE_CHECKOUT=false` verwenden. Die Schlüssel lassen sich lokal mit `npm run setup:keys` erzeugen. Vorhandene Verschlüsselungsschlüssel bei einer Datenmigration beibehalten. Die SSH-Verbindung prüfen, bevor du die Action startest.

Bei einer bestehenden Compose-Installation muss der bisherige Projektname erhalten bleiben, damit dieselben benannten Volumes benutzt werden. Du findest ihn mit `docker compose ls` oder am Label `com.docker.compose.project` eines bestehenden App-Containers. Setze diesen Wert als `HOSTINGER_COMPOSE_PROJECT`. Der Standardwert `otto-checkout-tool` passt zum Standardverzeichnis dieses Workflows. Ein anderer Projektname würde andere, anfangs leere Datenvolumes verwenden.

## GitHub-Secrets

Im GitHub-Repository unter **Settings → Secrets and variables → Actions → Secrets** als Repository-Secrets anlegen. Der Workflow benötigt kein zusätzliches GitHub-Environment.

| Secret | Inhalt |
| --- | --- |
| `HOSTINGER_HOST` | VPS-IPv4-Adresse oder SSH-Hostname, ohne `https://` |
| `HOSTINGER_USER` | SSH-Benutzer, zum Beispiel `deploy` |
| `HOSTINGER_SSH_KEY` | Vollständiger privater Deployment-Schlüssel einschließlich BEGIN-/END-Zeilen |
| `HOSTINGER_KNOWN_HOSTS` | Geprüfter SSH-Host-Key-Eintrag für diesen VPS |

Zum Ermitteln der Host-Key-Zeilen:

```sh
ssh-keyscan -H -p 65002 DEIN_VPS_HOST > hostinger-known-hosts
ssh-keygen -lf hostinger-known-hosts
```

Vergleiche den Fingerprint mit dem VPS über die Hostinger-Konsole, zum Beispiel mit `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. Erst danach den passenden Inhalt von `hostinger-known-hosts` als Secret übernehmen. Bei einem anderen Port muss `ssh-keyscan` denselben Port verwenden. Die Action verwendet strikte Host-Key-Prüfung und lernt keine ungeprüften Schlüssel während des Deployments.

Unter demselben GitHub-Menü bei **Variables** optional setzen:

| Variable | Standard |
| --- | --- |
| `HOSTINGER_PORT` | `65002` |
| `HOSTINGER_PATH` | `/opt/otto-checkout-tool` |
| `HOSTINGER_COMPOSE_PROJECT` | `otto-checkout-tool` |

Erlaubt sind eigene Projektordner unter `/opt`, `/srv`, `/var/www` oder `/home/BENUTZER`, ohne Leerzeichen, `..` oder Symlinks. Der Ordner wird mit dem Quellcode abgeglichen: Im Repository gelöschte Quelldateien werden auch auf dem Server entfernt. Nutze deshalb einen eigenen App-Ordner.

## Was erhalten bleibt

Die Übertragung schließt `.env`, weitere `.env.*`-Dateien außer der Vorlage, `data/`, `artifacts/`, `test-output/`, Browsercache, `node_modules` und Git-Metadaten aus. Diese ausgeschlossenen Serverdateien werden auch beim Entfernen alter Quelldateien geschützt. Passwörter, Tokens, lokale Daten und Browser-Sitzungen werden nicht von deinem Rechner hochgeladen. Die `.env` wird ausschließlich auf dem Server verwaltet.

Die vorhandenen Docker-Volumes für SQLite und Caddy bleiben erhalten. Es gibt kein `docker compose down --volumes`, keinen automatischen Datenimport und keine Änderung von `ALLOW_LIVE_CHECKOUT` durch die Action. Deinen lokalen Benutzer und den Einladungscode bekommst du online erst nach der in der Haupt-README beschriebenen Datenmigration.

Der Workflow serialisiert Deployments und bricht einen laufenden Deploy nicht bei einem neuen Push ab. Auf dem VPS schützt zusätzlich eine Dateisperre den Build und Containerwechsel. Ein fehlgeschlagener Build startet keine neuen Container; ein Fehler beim anschließenden Containerwechsel kann die laufende Version bereits betreffen. Es gibt keinen automatischen Rollback. GitHub zeigt den Deploy dann als fehlgeschlagen an. Details direkt auf dem VPS mit `docker compose --project-name DEIN_PROJEKT ps` und den Container-Logs prüfen. Aufbewahrte Logs können vertrauliche Inhalte enthalten und sollten nicht öffentlich geteilt werden.

## Prüfung und Quellen

Lokal werden Bash-Syntax, Workflow-Struktur und die vorhandenen Anwendungstests geprüft. Ein echter Deploy lässt sich erst mit deinen GitHub-Secrets und dem eingerichteten VPS verifizieren. Der Workflow führt vor jedem Deployment außerdem die Anwendungstests auf einem GitHub-Linux-Runner aus. Das temporäre Deaktivieren der Chromium-Sandbox betrifft nur die isolierten Test-Fixtures dieses Runners, nicht den Produktionscontainer.

- [GitHub: Deployment-Umgebungen](https://docs.github.com/en/actions/concepts/workflows-and-actions/deployment-environments)
- [GitHub: Gleichzeitige Workflow-Läufe steuern](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)
- [Docker: Compose up und Gesundheitsprüfung](https://docs.docker.com/reference/cli/docker/compose/up/)
