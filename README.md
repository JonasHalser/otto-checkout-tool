# Checkout Desk

Mehrbenutzer-Webapp für OTTO-Merklisten, Discord-Verfügbarkeitssignale, Preislimits und private PayPal-Übergaben. Responsive Oberfläche, installierbare PWA und Web Push. Oberfläche und Backend werden zusammen betrieben. Es gibt keine externen Schriftarten, Analytics oder Demo-Daten im produktiven System.

Implementiert sind Benutzerzugänge per Einladung, getrennte Browser-Kontexte, verschlüsselte OTTO-Passwörter/Sitzungen/PayPal-Links, stündliche Sitzungsprüfung, ein ausschließlich lesender Discord-Bot, exakte Variantenregeln, Produkt- und Versandlimits, Abwahl optionaler Leistungen, Checkout-Testmodus, Kauf mit Standardzahlung/Vorkasse und Übergabe an PayPal. Die Startseite zeigt allen angemeldeten Benutzern nur Alias, Produkt, Produktpreis und Zeitpunkt automatisch bestätigter Erfolge. Andere Accounts, Kaufversuche und Zahlungslinks bleiben privat.

Unter Einstellungen ist das Design als **Hell, Dunkel oder Systemeinstellung** wählbar. Die Auswahl gilt für dieses Gerät, bleibt nach Neuladen erhalten und lässt sich auch auf der Loginseite über das Sonnen-/Mond-Symbol umschalten.

Über **Produkte → Per ID merken** oder denselben Button beim jeweiligen Account lässt sich eine **Varianten-ID/SKU** auf die OTTO-Merkliste setzen. Voraussetzung ist die angemeldete OTTO-Browser-Sitzung dieses Accounts. Verwendet wird der bereitgestellte `POST /wishlist-view/item` direkt im Browser einschließlich seiner Cookies. Nur `item.variationId` wird ausgetauscht; Referrer, `sourceUrl`, `eventMergeId` und die übrigen Werte bleiben wie im gelieferten Aufruf. Ein vorhandenes Produkt wird ohne erneuten POST bestätigt. Bei einem neuen Produkt muss es nach dem Aufruf auf der Merkliste gefunden werden, damit das Tool Erfolg meldet. Eine Kaufregel mit Preisdeckel kann anschließend aus der geladenen Merkliste erstellt werden. Das funktioniert auch im Checkout-Testmodus, weil dabei nur Echtkäufe deaktiviert sind. Der Live-Aufruf gegen OTTO muss noch mit deinem eingeloggten Account überprüft werden.

**Stand der Verifikation:** Automatisierte API-, Zugriffs-, Preis-, Absturz- und Browserprüfungen verwenden lokale, aus den gelieferten HTML-Strukturen abgeleitete Fixtures. Ein echter OTTO-Kauf, der Discord-Kanal und iPhone-Push sind ohne deine Zugänge/Domain noch nicht live geprüft. Die Login- und Bestellbestätigungsseiten wurden nicht mitgeliefert. Login erfolgt deshalb interaktiv; Bestellbestätigung ist bewusst streng und kann bei abweichender OTTO-Seite eine manuelle Prüfung verlangen. Ein PayPal-Link kann an Browser/Cookies gebunden sein. Seine Nutzbarkeit auf einem anderen Gerät muss mit deinem echten Ablauf überprüft werden.

## GitHub Actions Deployment

Automatisches Deployment auf den Hostinger-VPS bei Push auf main oder manuell: [Einrichtung, GitHub-Secrets und Server-Voraussetzungen](deploy/GITHUB_ACTIONS.md). Der Workflow liegt unter .github/workflows/deploy-hostinger.yml und erhält die Server-Konfiguration und Datenvolumes.

## Hostinger

Für dieses Paket ist ein **Linux-VPS mit Docker Compose** vorgesehen. Hostinger beschreibt bei seinem Node.js-Web-/Cloud-Hosting Einschränkungen für dauerhafte Hintergrund-Worker und zusätzliche Dienste; für solche Anwendungen verweist Hostinger auf VPS: [offizielle Hosting-Limits](https://www.hostinger.com/support/hostinger-node-js-limits-for-web-and-cloud-plans/). Ein Upload der Frontend-Dateien allein reicht für Browser-Sitzungen und Discord nicht.

Der RAM-Bedarf hängt von der Zahl offener OTTO-Sitzungen ab. Beginne mit wenigen Accounts, beobachte den Speicher und setze `MAX_BROWSER_ACCOUNTS` passend. Pro Installation darf nur **eine** App-Instanz laufen. SQLite und der lokale Browser-Worker sind nicht für mehrere Replikate ausgelegt.

1. Domain/Subdomain per DNS auf den VPS zeigen lassen. Eingehend TCP 80/443 sowie optional UDP 443 freigeben. Port 3000 bleibt intern. Docker und Compose auf dem VPS einrichten.
2. Quellprojekt auf den VPS kopieren, ohne `.cache`, `node_modules`, lokale `.env` und Testdaten. Im Projektverzeichnis:

   ```sh
   cp .env.example .env
   docker compose build app
   docker compose run --rm --no-deps app node scripts/keys.js
   ```

3. Die vier erzeugten Schlüsselwerte in `.env` übernehmen. Zusätzlich `APP_DOMAIN`, `APP_ORIGIN`, `VAPID_SUBJECT`, `DISCORD_BOT_TOKEN` und `DISCORD_CHANNEL_ID` setzen. `APP_ORIGIN` muss exakt der HTTPS-URL ohne abschließenden Slash entsprechen. Beispiel: `https://checkout.meinedomain.de`. `ALLOW_LIVE_CHECKOUT=false` zunächst beibehalten. Schlüssel niemals weitergeben oder ins Git-Repository aufnehmen.
4. Starten:

   ```sh
   docker compose up -d
   docker compose logs --tail=50 app
   ```

   Caddy beschafft automatisch das HTTPS-Zertifikat. Die Domain muss erreichbar sein. Der Chromium-Sandbox-Betrieb nutzt einen nicht privilegierten Benutzer und das mitgelieferte Playwright-seccomp-Profil; der VPS-Kernel muss unprivilegierte User-Namespaces unterstützen. Keine globale Sandbox-Deaktivierung oder privilegierten Container verwenden. Bei Sandbox-Fehlern die Host-Konfiguration prüfen.

5. Website öffnen, ersten Benutzer mit `SETUP_TOKEN` registrieren. Er wird Administrator. Alias und ein selbst gewähltes Passwort verwenden. Es gibt keine Passwortvorgaben zu Länge oder Zeichentypen; ein Passwort muss eingegeben werden. Dieselbe freie Wahl gilt beim Ändern des Passworts. Danach unter Einstellungen Einladungen für weitere Nutzer erzeugen. Alternativ lokal `npm run invite:create` oder im Container `docker compose exec app node scripts/create-invite.js` ausführen. Jeder Code ist einmalig und 48 Stunden gültig. `SETUP_TOKEN` nach der Erstregistrierung aus `.env` entfernen und App neu erstellen; öffentliche Registrierung ohne Einladung ist gesperrt.
6. OTTO-Account anlegen, „Sitzung öffnen“ wählen und den Login selbst durchführen. Im Browserbild Felder anklicken, Text/Passwort mit „Einfügen“ eingeben; Tab/Enter/Scroll sind verfügbar. Bei einer Sicherheitsprüfung direkt im bereitgestellten Browser fortfahren. Das Tool umgeht keine Zugangskontrollen. Falls OTTO die Anmeldung im Serverbrowser nicht erlaubt, ist dieser Account nicht verwendbar.
7. „Merkliste laden“ und Produkte auswählen. Der angegebene Preisdeckel gilt **pro Produkt, Menge 1**, der Versanddeckel separat. Produktregel und Account aktivieren. Zahlungsart pro Account: OTTO-Standard, PayPal oder Vorkasse. Ohne explizite Umstellung bleibt die OTTO-Auswahl erhalten.
8. Unter Einstellungen den Beispieltext aus Discord als Testsignal einfügen. Testsignale sind auch bei eingeschaltetem Echtbetrieb immer Testläufe. Ein Test legt das Produkt in den Warenkorb, wählt optionale Services ab, prüft den Checkout und endet vor „Jetzt kaufen“. Danach den Warenkorb manuell leeren, bevor weitere Tests oder echte Signale verarbeitet werden. Vorhandene Waren werden niemals automatisch gelöscht oder mitgekauft.
9. Nach Prüfung aller Limits und Zahlungsarten `ALLOW_LIVE_CHECKOUT=true` setzen und App neu erstellen:

   ```sh
   docker compose up -d --force-recreate app
   ```

   Echte Discord-Signale können nun bei aktiven Accounts und Regeln verbindliche Bestellungen auslösen. Den ersten echten Ablauf beobachten und die Bestellung bei OTTO vergleichen. Das Tool hat keine Lieferadresseingabe; es nutzt die im OTTO-Checkout hinterlegte Adresse.

## Discord nur lesen

Im [Discord Developer Portal](https://discord.com/developers/applications) eine Bot-Anwendung erstellen. Unter Bot den **Message Content Intent** aktivieren. Token ausschließlich serverseitig in `.env` speichern. Dem Zielserver den Bot hinzufügen und nur im Zielkanal **View Channel** erlauben; optional **Read Message History**, falls später Historienlesen benötigt wird. **Send Messages**, Reaktionen, Threads und weitere Schreibrechte verweigern. Kein Administratorrecht. Technischer Hintergrund: [Discord Gateway und Intents](https://docs.discord.com/developers/events/gateway).

Das Tool liest neue `messageCreate`-Events einschließlich Embeds, schreibt keine Nachrichten und verarbeitet keine alten Kanalnachrichten beim Start. Die Kanal-ID aus Discord übernehmen, keinen Einladungslink. Ein persönlicher Discord-Account-Token ist nicht geeignet. Wenn du dem fremden Kanal keinen Bot hinzufügen darfst, muss dessen Betreiber den Zugriff ermöglichen; der normale Benutzerzugang allein genügt hier nicht.

Erkannt werden direkte HTTPS-Produktlinks auf `otto.de/p/…` mit `variationId`, sowie explizite SKU-/Varianten-ID-Felder zusammen mit `otto.de`. Dein Beispiel mit `variationId=1861967682` und `SKU 1861967682` ergibt genau ein Signal. Ein Link nur mit Produkt-ID wird ausschließlich auf Regeln mit derselben gespeicherten Produkt-ID angewandt. Für Varianten nutze vorzugsweise den eindeutigen `variationId`-Link. Discord-Preise dienen nicht als Kaufentscheidung: Das Limit wird anhand des OTTO-Warenkorbs und erneut im Checkout geprüft.

## PayPal und iPhone

Nach dem Kaufbutton wird eine tatsächliche HTTPS-Navigation zu `paypal.com`/Unterdomains erkannt. Der vollständige Link wird verschlüsselt gespeichert und nur über den eigenen angemeldeten Checkout abrufbar. Die Push-Nachricht enthält nur den internen Checkout-Pfad und keine Zahlungs-URL. Der Klick führt zur Detailseite; eine abgelaufene App-Anmeldung verlangt zunächst Login und behält den Zielpfad bei.

Auf iOS 16.4 oder neuer die HTTPS-Website in Safari zum Home-Bildschirm hinzufügen, darüber öffnen und unter Einstellungen „Aktivieren“ wählen. Der Button schaltet Benachrichtigungen **für dieses Gerät** ein oder aus. Browserberechtigungen lassen sich bei einer Ablehnung nur in den Geräte-/Browsereinstellungen wieder freigeben. Siehe [Apple Web Push](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers).

Die Server-Sitzung bleibt während der PayPal-Übergabe stehen. Weitere Käufe über diesen Account sind gesperrt. Falls die Bestellbestätigung in dieser Browser-Sitzung ankommt, erkennt das Tool sie. Erfolgt die Zahlung vollständig auf dem iPhone, ist der Browserkontext ein anderer und der Server kann den Erfolg möglicherweise nicht automatisch verifizieren. „Bei OTTO geprüft · Sperre lösen“ markiert dann einen **manuell geprüften** Ablauf, niemals einen automatisch bestätigten Erfolg. Dafür existiert kein offizieller OTTO-Händler-Webhook in diesem Projekt. Ohne bestätigte Bestellung erscheint kein Community-Erfolg. Für eine verlässliche automatische Historie dieses geräteübergreifenden Falls ist zusätzliche verifizierbare Bestellevidenz nötig.

Links werden nach sieben Tagen bei der stündlichen Bereinigung entfernt; die Bestellung bleibt erhalten. PayPal kann Links früher ungültig machen. Ein Link ersetzt keine Zahlungsfreigabe durch dich.

## Schutz vor Fehl- und Doppelkäufen

- Ein Browserkontext und eine Ausführungssperre pro OTTO-Account; andere Accounts können parallel verarbeitet werden.
- Genau eine erwartete Variante in Menge 1, Produktlimit, Gesamtpreis inklusive maximalem Versand und keine ausgewählten Zusatzleistungen. Unbekannte oder unlesbare Zustände brechen den Kauf ab.
- Vor dem Kaufklick wird der Versuch dauerhaft gespeichert und die Regel pausiert. Discord-Doppelzustellungen erzeugen keine zweite Bestellung. Nach einem Absturz gilt ein bereits ausgelöster Versuch als unklar.
- Offene PayPal-Zahlungen und unklare Kaufversuche sperren neue Käufe auf demselben Account. Erst bei OTTO prüfen, danach bewusst lösen. Erfolgreich gekaufte Varianten lassen sich für denselben gespeicherten Account nicht erneut aktivieren.
- Bei einem Fehler vor dem Kauf bleibt ein eventuell hinzugefügtes Produkt im Warenkorb. Dieser muss vor dem nächsten Versuch manuell geprüft werden. Es gibt keinen automatischen Wiederholungs-Kaufklick.

## Lokal entwickeln und prüfen

Node.js 24 oder neuer verwenden. Unter PowerShell gegebenenfalls `npm.cmd` statt `npm` nutzen.

Für einen schnellen lokalen Erststart:

```sh
npm ci
npm run browser:install
npm run setup:local
npm run dev
```

`setup:local` erzeugt eine neue, ignorierte `.env` mit eigenen Schlüsseln, einer Bindung an `127.0.0.1`, deaktivierten Echtkäufen und einem Setup-Token für die erste Registrierung unter `http://localhost:3000`. Eine vorhandene `.env` wird nicht überschrieben. Den angezeigten Setup-Token beim Registrieren eintragen und Benutzername/Passwort selbst wählen. Der Prozess bleibt zum Testen geöffnet; Beenden mit Strg+C. Die lokale HTTP-Adresse reicht für die Desktop-Oberfläche, ersetzt aber keine öffentliche HTTPS-Domain für iPhone-Push.

Alternativ alle Werte manuell setzen:

```sh
npm ci
npm run browser:install
npm run setup:keys
```

`.env.example` nach `.env` kopieren, generierte Werte eintragen, lokal `NODE_ENV=development`, `APP_ORIGIN=http://localhost:3000` und `TRUST_PROXY=0` setzen. Dann `npm run dev`. In einer eingeschränkten Umgebung den Browsercache im Projekt halten: PowerShell `$env:PLAYWRIGHT_BROWSERS_PATH="$PWD/.cache/playwright"` vor Browserinstallation und Start setzen. `npm test` erkennt diesen Projektcache automatisch. Tests gehen nicht ins echte Discord und lösen keine echten Käufe aus.

```sh
npm test
```

Die zwölf Anwendungstests prüfen Mandantentrennung, nur einmal verwendbare Einladungen, CSRF, verschlüsselte Daten, Discord-Beispielerkennung, Preis-/Mengen-/Servicegrenzen, Crash-Sperren, Pausieren vor dem Kauf, HTML-Preisauslese, Desktop-/Mobiloberfläche und den simulierten Browserablauf bis zur PayPal-Weiterleitung. Zusätzlich prüfen sie Theme-Persistenz, Systemdesign-Wechsel und das Hinzufügen einer Variante zur Merkliste mit exakt dem vorgegebenen Request, den richtigen Cookies, Fehlerantworten und Bestätigung nach Neuladen. Die Snapshot-Auslese wurde außerdem direkt mit den gelieferten Warenkorb- und Checkout-HTML-Dateien geprüft: Variante, Menge, Preis, Versand und Zahlungsart werden erkannt. UI-Screenshots liegen nach `npm test` lokal unter `.cache/screenshots`. Der Docker-Build konnte in der Entwicklungsumgebung ohne Docker nicht ausgeführt werden und muss auf dem VPS geprüft werden.

## Betrieb und Daten

Benutzerpasswörter sind mit scrypt gehasht; OTTO-Passwörter, Browser-State, Push-Abos und PayPal-Links mit AES-256-GCM verschlüsselt. App-Sessions haben HttpOnly-/SameSite-Cookies, in Produktion zusätzlich Secure. Private API-Antworten und Browserbilder werden nicht gecacht. Alle privaten Abfragen prüfen den angemeldeten Eigentümer. Account-E-Mail und Produktmetadaten liegen für die serverseitige Verwaltung im geschützten Datenbankvolume; das ist keine vollständige Datenträgerverschlüsselung.

`checkout_data` und `.env` getrennt sichern. **ENCRYPTION_KEY dauerhaft aufbewahren**: Ohne denselben Schlüssel können bestehende Sitzungen/Links nicht entschlüsselt werden. Für eine konsistente Sicherung App kurz stoppen und das Volume sichern oder SQLite-Backup verwenden. Niemals das gesamte `data`-Verzeichnis, `.env`, Browserzustände oder HTTP-Cookies teilen. `public` enthält ausschließlich statische Assets.

Lokal erstellte Tool-Benutzer können sich nach dem Hosting mit denselben Zugangsdaten anmelden, wenn die lokale SQLite-Datenbank konsistent in das `checkout_data`-Volume übernommen wird. Auch Einladungen und gespeicherte Accountdaten werden damit übernommen. Für verschlüsselte OTTO-Daten muss auf dem Server derselbe `ENCRYPTION_KEY` gesetzt sein. Nur das Quellcode-ZIP enthält diese Benutzer noch nicht. Bei einer frischen Server-Datenbank werden Zugänge dort neu angelegt.

Updates: Quellcode ersetzen, `docker compose build app`, dann `docker compose up -d`. Die Daten liegen im Volume. Beim Neustart werden aktive Sessions aus dem verschlüsselten State wiederhergestellt, soweit OTTO sie noch akzeptiert; ein stündlicher Reload garantiert keine dauerhafte Anmeldung.

Aktuell fehlt eine Administrationsoberfläche zum Sperren/Löschen von App-Nutzern und zum Zurücksetzen vergessener Zugangspasswörter. Ein Benutzer kann sein eigenes Passwort in den Einstellungen ändern. Vor öffentlichem Betrieb mit fremden Nutzern sollten diese Verwaltungsabläufe ergänzt werden.
