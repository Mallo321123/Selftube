# Selftube

Ein selbst gehosteter, anonymer YouTube-Client mit Mehrbenutzerbetrieb und einer Oberfläche, die sich wie YouTube anfühlt.

- **Anonym:** Videos, Vorschaubilder, Suche und Feeds laufen über deinen Server. Google sieht nur die IP des Servers, nicht deine.
- **Mehrere Benutzer:** Login, Admin-Verwaltung, private Abos, eigener Verlauf und eigene Playlists pro Benutzer.
- **Geteilte Playlists:** Eine Playlist lässt sich mit anderen Benutzern der Instanz teilen (*Teilen* auf der Playlist-Seite), wahlweise zum Bearbeiten oder nur zum Ansehen. Wer etwas hinzugefügt hat, steht am Video. Mitglieder finden die Playlist unter *Playlists → Mit mir geteilt* und können sie verlassen. Umbenennen, Teilen und Löschen bleibt dem Besitzer vorbehalten.
- **Verlauf mit Fortsetzen:** Die Abspielposition wird alle 10 s, beim Pausieren und beim Schließen gespeichert. Auf jedem Gerät geht es an derselben Stelle weiter.
- **Voller Takeout-Import:** Abos, Wiedergabeverlauf (JSON oder HTML), Playlists, „Später ansehen“ und „Mag ich“. Funktioniert auch mit deutschen und anderssprachigen Exporten.
- **SponsorBlock:** Pro Kategorie einstellbar (automatisch überspringen, Button, nur anzeigen, aus). Die Abfrage läuft k-anonym über ein Hash-Präfix.
- **Alle Formate:** Videos, Shorts (vertikaler Feed) und Livestreams. Jedes Format lässt sich einzeln ausblenden.
- **DeArrow & Return YouTube Dislike (optional):** Unter *Einstellungen → Erweiterungen* einschaltbar: Community-Titel und -Thumbnails statt Clickbait, und geschätzte Dislike-Zahlen. Die Abfragen stellt der Server, DeArrow k-anonym über ein Hash-Präfix. Ist der DeArrow-Thumbnail-Server ausgelastet, zeigt Selftube YouTubes automatisches Standbild nahe am gewählten Zeitpunkt.
- **Archiv & Downloads:** Videos auf dem eigenen Server archivieren (wählbare Auflösung oder nur Tonspur). Archivierte Videos werden direkt vom Server abgespielt, ohne Anfrage an YouTube, und bleiben auch, wenn das Original verschwindet. Jeder Benutzer hat ein Kontingent, das der Admin einstellt. Außerdem lässt sich jedes Video in einer wählbaren Auflösung oder als M4A-Tonspur auf das eigene Gerät herunterladen.
- **Transkript-Suche:** Auf der Videoseite öffnet *Transkript* die Untertitel als Text. Suchen, Treffer anklicken, und das Video springt zur Stelle. Funktioniert auch offline mit archivierten Videos.
- **Nur Ton:** Im Player-Menü (⚙ → *Nur Ton*) lädt Selftube nur die Tonspur und zeigt das Vorschaubild. Das spart Datenvolumen, etwa für Musik oder Podcasts unterwegs. Ist die Tonspur archiviert, kommt sie direkt vom Server. Bei Quellen, die Bild und Ton nur gemeinsam liefern, wird normal abgespielt.
- **Statistiken:** Schauzeit pro Tag und Wochentag, meistgeschaute Kanäle, Formate, von SponsorBlock gesparte Zeit und Verlauf pro Monat – alles auf dem eigenen Server berechnet.
- **Import & Export:** Import aus Google Takeout, NewPipe (Datenbank-Backup oder Abo-JSON), FreeTube, Invidious (JSON oder OPML) und aus einer anderen Selftube-Instanz. Export als Komplett-JSON (wieder importierbar), OPML, NewPipe- und Invidious-Format.
- **Empfehlungen:** Grundlage sind Videos, die du wirklich angesehen oder mit „Mag ich“ markiert hast. Nach wenigen Sekunden abgebrochene Videos zählen nicht, und ihre Kanäle rutschen nach hinten. Die Startseite lädt beim Scrollen endlos nach: erst nah an dem, was du zuletzt gesehen hast, weiter unten mit älteren Interessen und neuen Kanälen und Themen. Über das ⋮-Menü blendet *Nicht interessiert* ein einzelnes Video aus. Alles wird auf deinem Server berechnet.
- **Kanäle blockieren:** Über das ⋮-Menü eines Videos oder auf der Kanalseite („Kanal nicht empfehlen“). Videos blockierter Kanäle tauchen nicht mehr auf Startseite, Abo-Feed, Shorts, Suche und ähnlichen Videos auf. Die Kanalseite selbst bleibt erreichbar, die Liste steht unter *Einstellungen → Inhalte*.
- **KI-Kennzeichnung:** Videos mit YouTubes Label „Mit KI erstellt“ bekommen einen KI-Chip, auf der Videoseite steht YouTubes Hinweistext. Optional blendet Selftube KI-Inhalte überall aus (Feeds, Suche, Kanäle, ähnliche Videos). Weil YouTube das Label nur auf der Videoseite liefert, prüft ein Hintergrundjob neue Videos einzeln (eine Anfrage alle 1,5 s, nur wenn jemand den Filter nutzt). Zusätzlich zählen eindeutige Titel-Hinweise wie `#aiart` oder „KI-generiert“.
- **Live-Chat:** steht bei laufenden Streams neben dem Video (auf dem Handy darunter), bei aufgezeichneten läuft er über *Chat* passend zur Abspielposition mit. Den Chat holt der Server, pro Stream nur einmal für alle Zuschauer. Mitlesen geht ohne Google-Konto, zum Schreiben braucht es ein verknüpftes.
- **Vorschaubilder beim Spulen:** Über der Zeitleiste erscheint das Bild der jeweiligen Stelle, auch beim Ziehen mit dem Finger. Bei laufenden Streams und ohne Verbindung zu YouTube gibt es keine.
- **Vorschau beim Darüberfahren:** Bleibt die Maus auf einem Vorschaubild stehen, spielt das Video dort stumm ab. Ton und Position lassen sich direkt im Bild ändern, ein Klick öffnet das Video an derselben Stelle. Der Verlauf bleibt unberührt. Abschaltbar unter *Einstellungen → Wiedergabe*.
- **Premieren und geplante Livestreams:** werden im Abo-Feed mit Startzeit angezeigt, die Videoseite zählt bis zum Start herunter und startet dann von selbst. Livestreams und Premieren lassen sich getrennt ausblenden.
- **360°- und VR180-Videos:** umsehen durch Ziehen oder mit W/A/S/D, zoomen mit +/−, mit zwei Fingern oder im Vollbild mit dem Mausrad. Archiv und Downloads speichern das ganze Panorama samt Projektionsangaben, die Dateien laufen auch in anderen 360°-fähigen Playern.
- **Player-Voreinstellungen:** Autoplay, nächstes Video, Qualität, Codec (AV1/VP9/H.264), Vorausladen (30 s bis 5 min), Geschwindigkeit, Untertitel, Kinomodus, YouTube-Tastenkürzel.
- **Tonspur nach Sprache:** Du legst fest, welche Sprachen du verstehst. Diese Videos laufen immer im Original. Für alle anderen kannst du eine Sprache wählen, in der die synchronisierte Tonspur gespielt wird, falls es eine gibt.
- **Optionales Google-Konto pro Benutzer:** nur zum Liken, Kommentieren und Schreiben im Live-Chat über die offizielle YouTube Data API.
- **Meine Kommentare:** alle über Selftube geschriebenen und per Takeout importierten Kommentare mit ihren Antworten. Neue Antworten werden stündlich gesucht (bei Themen, in denen 30 Tage nichts passiert ist, täglich) und oben in der Leiste angezeigt.
- **MCP-Server:** KI-Assistenten wie Claude können suchen, Transkripte lesen, Abos, Verlauf und Playlists abfragen und auf Wunsch ändern, siehe [unten](#ki-assistenten-mcp).
- **PWA:** lässt sich auf Handy und Desktop wie eine App installieren.

## Schnellstart (Docker)

```bash
cp .env.example .env
# Secrets setzen:
sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/; s/^APP_SECRET=.*/APP_SECRET=$(openssl rand -hex 32)/" .env
docker compose up -d --build
```

Danach `http://localhost:3000` öffnen. **Das erste Konto wird automatisch Administrator.** Weitere Benutzer legst du unter *Einstellungen → Verwaltung* an, oder du schaltest dort die offene Registrierung ein.

Hinter einem Reverse-Proxy (z. B. HAProxy, Caddy) setzt du `PUBLIC_URL=https://tube.example.org`. Session-Cookies werden dann automatisch als `Secure` markiert.

**Hinweise für Reverse-Proxys:**
- Video-Thumbnails (`/img/i.ytimg.com/vi/<id>/<größe>.jpg`) sind ohne Login abrufbar und als `public` cachebar. Ein Proxy-Cache, der bei Bildern Cookies entfernt, funktioniert dafür also. Avatare, Banner, Videos und die API brauchen das Session-Cookie und dürfen nicht über einen Cache mit Cookie-Entfernung laufen.
- Fehlende Thumbnail-Größen ersetzt Selftube serverseitig durch kleinere, Kanäle ohne Avatar bekommen ein Buchstaben-Bild. So entstehen keine 404-Serien, die eine Scanner-Abwehr (z. B. HAProxy `http_err_rate`) als Angriff werten könnte. Den Selftube-Host von solchen Regeln auszunehmen, schadet trotzdem nicht.
- Für flüssiges Streaming sollte der Proxy Antworten nicht puffern (nginx: `proxy_buffering off;`).

## Architektur

```
Browser (React + Shaka Player)
   │  /api  JSON        /vp/*  Video-Proxy (Range)     /img/*  Bild-Proxy
   ▼
Fastify (Node 24, TypeScript) ──── PostgreSQL
   │
   ├─ Abo-Feeds:   YouTube-RSS pro Typ (UULF=Videos, UUSH=Shorts, UULV=Live), Hintergrundjob
   ├─ Metadaten:   youtubei.js (InnerTube), Suche, Kanäle, Kommentare, Empfehlungen
   ├─ Streams:     InnerTube-Clients (VISIONOS → IOS → ANDROID_VR → TV_SIMPLY) → yt-dlp
   └─ SponsorBlock, Google OAuth (optional)
```

### Warum das stabil ist

YouTube ändert seine internen Schnittstellen ständig. Selftube fängt das auf mehreren Ebenen ab:

1. **Abo-Feeds über RSS.** Das ist die stabilste öffentliche Schnittstelle von YouTube (seit Jahren unverändert, ohne Token, ohne JavaScript). Der Feed wird aus der Datenbank ausgeliefert, deine Abos funktionieren also auch, wenn YouTube gerade Probleme macht.
2. **Fallback-Kette für Streams.** Jeder Client wird geprüft, auch *tief* in der Datei (bei 85 %). So fallen URLs auf, die YouTube ohne PO-Token nach ein paar MB abschneidet. Clients, die zweimal in Folge scheitern, werden 10 Minuten übersprungen (Circuit-Breaker).
3. **yt-dlp als letzte Instanz.** yt-dlp ist der am schnellsten gepflegte Extraktor. Selftube baut aus seinen Formaten ein vollwertiges DASH-Manifest (bis 4K/AV1); die Byte-Ranges liest es selbst aus dem MP4-Header. Danach kommen HLS und progressive Formate. Der Container aktualisiert yt-dlp **täglich automatisch**.
4. **Abgelaufene URLs:** Der Player holt bei HTTP-Fehlern einmal frische URLs und spielt an derselben Stelle weiter.
5. **Robustes Parsing:** Jedes einzelne Element wird defensiv normalisiert. Ein kaputtes Element bringt nie eine ganze Seite zum Absturz.

Unter *Einstellungen → Verwaltung → Stream-Abruf* siehst du, welche Clients gerade funktionieren.

### Wenn YouTube „Bestätige, dass du kein Bot bist“ meldet

Das betrifft vor allem IPs von Rechenzentren (Hetzner, OVH …). Abhilfe:

- Selftube zu Hause betreiben (private IP), **oder**
- nur den YouTube-Verkehr über einen HTTP-Proxy mit privater IP schicken: `YT_PROXY=http://user:pass@host:port`. Das gilt für Metadaten, Streams und yt-dlp.

### VPN mit automatischem Serverwechsel

Der optionale Container [gluetun](https://github.com/qdm12/gluetun) leitet nur den YouTube-Verkehr über einen VPN-Anbieter: Metadaten, Video-Streams und yt-dlp. RSS-Feeds, SponsorBlock und der Zugriff auf die App laufen weiter direkt.

1. In `.env` die Zugangsdaten des Anbieters eintragen (Vorlage im unteren Teil von `.env.example`, Anbieter-Liste im [gluetun-Wiki](https://github.com/qdm12/gluetun-wiki/tree/main/setup/providers)) und setzen:
   ```env
   YT_PROXY=http://gluetun:8888
   VPN_CONTROL_URL=http://gluetun:8000
   VPN_CONTROL_API_KEY=<openssl rand -hex 24>
   ```
2. Mit Profil starten: `docker compose --profile vpn up -d`

Wenn YouTube mit Bot-Prüfungen antwortet, startet Selftube das VPN über die Steuer-API von gluetun neu und bekommt damit einen anderen Server und eine neue IP. Auslöser sind:

- `VPN_BOT_THRESHOLD` (Standard 3) Bot-Prüfungen in Folge, auch wenn yt-dlp das Video noch retten konnte. Dann wird im Hintergrund gewechselt.
- Kein Abrufweg funktioniert mehr. Dann wird sofort gewechselt und das Video erneut geladen.
- Die regelmäßige Prüfung (alle `VPN_CHECK_MINUTES`, Standard 15) stellt fest, dass die aktuelle IP blockiert ist. So wird gewechselt, bevor jemand auf einen Fehler stößt.

Jeder neue Server wird **vor der Nutzung getestet**: Selftube fragt die Player-Daten für ein zufälliges Video aus dem Verlauf irgendeines Benutzers ab, damit der Test wie normales Schauen aussieht und nicht immer dasselbe Video trifft. Gelöschte, private oder altersbeschränkte Videos zählen nicht als Sperre, dann wird das nächste probiert. Liefert keines ein Ergebnis, wird `VPN_CHECK_VIDEO` verwendet. Ein Test ohne Ergebnis wird sofort bis zu zweimal und danach im Abstand weniger Minuten wiederholt. Das gilt auch, wenn gluetun die neue IP erst später meldet. Ist auch die neue IP blockiert, geht es direkt zum nächsten Server, bis zu `VPN_MAX_ATTEMPTS` (Standard 5) Versuche. Blockierte IPs merkt sich Selftube 6 Stunden lang und überspringt sie, falls gluetun wieder bei ihnen landet. Anfragen, die während eines Wechsels eintreffen, warten auf den neuen Server, statt in den halb abgebauten Tunnel zu laufen.

Zwischen zwei automatischen Wechseln liegen mindestens `VPN_ROTATE_COOLDOWN_MINUTES` (Standard 10). Mehrere Länder in `VPN_SERVER_COUNTRIES` bedeuten mehr Server zum Durchwechseln. Alle Benutzer sehen in der Kopfzeile den Zustand des aktuellen Servers: grün = Test bestanden, rot = von YouTube blockiert, grau = unbekannt (noch nicht getestet oder Test ohne Ergebnis), gelb = Wechsel läuft. Ein Server gilt erst dann als funktionierend, wenn er seit seiner Aktivierung getestet wurde; ein altes Ergebnis von einem früheren Besuch zählt nicht. Status, Standort der IP, die zuletzt genutzten IPs mit Prüfergebnis und einen Button für den manuellen Wechsel findest du unter *Einstellungen → Verwaltung*.

Hinweis: VPN-IPs teilen sich viele Nutzer und werden von YouTube teils genauso geprüft wie Rechenzentrums-IPs. Wie gut das funktioniert, hängt vom Anbieter ab.

### Sicherheit

- **Brute-Force-Schutz beim Login**, dreistufig:
  - pro IP und Benutzername: 5 Fehlversuche → 1 Minute Sperre, jede weitere Sperre doppelt so lang, maximal 1 Stunde
  - pro IP über alle Benutzernamen (gegen das Durchprobieren geleakter Zugangsdaten): 20 Fehlversuche in 15 Minuten → 15 Minuten, maximal 4 Stunden
  - pro Konto über alle IPs (gegen verteiltes Raten): 10 Fehlversuche in 15 Minuten → 5 Minuten, maximal 1 Stunde

  Unbekannte und bekannte Benutzernamen antworten gleich schnell und mit derselben Meldung. Registrierungen sind auf 5 pro Stunde und IP begrenzt, die Passwortänderung hat eine eigene Sperre.
- **Vertrauenswürdige Proxys:** `X-Forwarded-For` wird nur von privaten Netzen akzeptiert (`TRUST_PROXY`). Wer den Port direkt erreicht, kann seine IP also nicht fälschen und so die Sperren umgehen.
- **Sessions:** argon2id-Passwörter, zufällige Session-Tokens (nur der Hash liegt in der Datenbank), `httpOnly`- und `SameSite=Lax`-Cookies, hinter HTTPS mit `Secure`. Unter *Einstellungen → Konto → Angemeldete Geräte* lassen sich einzelne oder alle anderen Geräte abmelden. Eine Passwortänderung meldet alle anderen Geräte ab.
- **CSRF:** Schreibende API-Aufrufe brauchen einen eigenen Header, den fremde Seiten nicht setzen können.
- **Security-Header:** strikte Content-Security-Policy (keine Inline-Skripte, keine fremden Quellen), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`.
- **API-Ratenlimit:** Endpunkte, die YouTube abfragen, erlauben pro Benutzer `API_RATE_LIMIT` Anfragen pro Minute (Standard 120). Das schützt die IP-Reputation deines Servers, falls ein Konto missbraucht wird.
- **Security-Log:** Logins, Fehlversuche, Sperren, Admin-Aktionen und Ratenlimits erscheinen als JSON-Zeilen mit `"security":true` und `"event":"…"` im Container-Log. Wazuh, Loki oder fail2ban können darauf filtern, z. B. auf `auth.login_failed` oder `auth.login_blocked`.
- **Container:** läuft als unprivilegierter Benutzer, ohne Linux-Capabilities, mit `no-new-privileges`. Ohne gesetztes `APP_SECRET` (mindestens 16 Zeichen) startet er gar nicht erst.

Die Sperrzähler liegen im Speicher. Nach einem Neustart beginnen sie von vorn. Für eine einzelne Instanz ist das ausreichend.

### Performance

- Feeds, Verlauf und Playlists sind reine SQL-Abfragen mit passenden Indizes.
- YouTube-Antworten werden im Speicher gecacht, gleichzeitige Anfragen dedupliziert.
- Der Video-Proxy streamt direkt (undici) und unterstützt Range-Requests.
- Frontend: Code-Splitting pro Seite. Shaka Player wird erst geladen, wenn ein Video startet. Gehashte Assets werden ein Jahr gecacht. Die nächste Video-Seite wird vorab geladen.


## Archiv & Downloads

Beides läuft über yt-dlp und ffmpeg im Container. Es gibt pro Video und Qualität nur eine Datei, auch wenn mehrere Benutzer dasselbe Video archivieren. Für das Kontingent zählt sie trotzdem bei jedem von ihnen.

- **Archivieren** (Videoseite → *Archivieren*): Die Datei bleibt, bis sie niemand mehr im Archiv hat. Vor dem Download schätzt Selftube die Größe anhand der Bitraten und prüft das Kontingent. Archivierte Videos spielt der Player direkt vom Server ab, ohne Anfrage an YouTube. Die Übersicht steht unter *Du → Archiv*.
- **Herunterladen** (Videoseite → *Herunterladen*): Der Server lädt die Datei, der Browser speichert sie danach automatisch. Die Datei bleibt `DOWNLOAD_KEEP_HOURS` auf dem Server und zählt nicht zum Kontingent. Pro Benutzer laufen höchstens drei Downloads gleichzeitig.
- **Formate:** Bis 1080p wird H.264/AAC in MP4 bevorzugt, das läuft überall. 1440p und 4K gibt es bei YouTube nur als VP9/AV1, die landen ebenfalls in MP4. Die Tonspur ist M4A (AAC).
- **Kontingent:** Unter *Einstellungen → Verwaltung → Archiv & Downloads* gibt es ein Standard-Kontingent und pro Benutzer ein eigenes. `0` schaltet das Archiv für diesen Benutzer ab.
- **Speicherort:** Das Volume `archive` (`/data/archive`). Für große Archive in der `docker-compose.yml` auf eine große Platte legen, z. B. `- /mnt/hdd/selftube:/data/archive`. Das Verzeichnis muss dem Benutzer `node` (UID 1000) gehören.
- **Offline-Kopie:** Zu jedem archivierten Video speichert Selftube Beschreibung, Kapitel, Vorschaubild und bis zu 10 Untertitel in der Datenbank. Antwortet YouTube nicht oder ist das Video gelöscht, öffnet sich die Videoseite aus dem Archiv. Älteren Archiv-Einträgen wird die Kopie im Hintergrund ergänzt.
- **Fehler:** Vorübergehende Fehler (Bot-Prüfung, Netzwerk, VPN-Wechsel) versucht Selftube bis zu viermal erneut. Verschwundene Dateien werden neu geladen. Fehlt der ganze Datenträger, hält das Archiv an und meldet es in der Verwaltung, statt alles neu herunterzuladen. Erkannt wird das an der Datei `.selftube-archive` im Archiv-Verzeichnis.
- **Volle Platte:** `ARCHIVE_MIN_FREE_GB` bleiben immer frei; Downloads warten so lange.

Jeder Download ist YouTube-Verkehr über die Server-IP bzw. das VPN. Deshalb lädt Selftube standardmäßig nur eine Datei gleichzeitig (`ARCHIVE_CONCURRENCY`).

## PO-Token-Provider (optional)

YouTube verlangt von Web-Clients einen „Proof of Origin“-Token, den das verschleierte BotGuard-Skript im Browser erzeugt. Selftube kommt meist ohne aus (App-Clients wie Vision Pro/iOS/TV), aber wenn YouTube diese Zugänge sperrt, hilft ein selbst gehosteter [bgutil-Provider](https://github.com/Brainicism/bgutil-ytdlp-pot-provider):

- Selftube probiert dann zusätzlich den Mobile-Web-Client mit Token (aktuell oft nur 360p, weil YouTube Web-Clients sonst auf SABR zwingt).
- yt-dlp bekommt über das mitgelieferte Plugin Tokens für alle Clients, die einen brauchen.

```bash
docker compose --profile pot up -d
```

und in der `.env`: `POT_PROVIDER_URL=http://pot-provider:4416`. Der Status steht unter *Einstellungen → Verwaltung*.

**Datenschutz:** Der Provider läuft nur bei dir. BotGuard vermisst dort die Server-Umgebung, nie den Browser deiner Nutzer, und Google erfährt nichts, was es durch die Video-Abrufe nicht ohnehin sieht. Weil der Provider fremden, verschleierten Code ausführt, läuft er ohne Rechte, mit schreibgeschütztem Dateisystem und in einem eigenen Netz ohne Zugriff auf die Datenbank. Seinen Port nie veröffentlichen – der Server hat keine Authentifizierung. Mit VPN holt er seine Tokens über dieselbe Ausgangs-IP. Öffentliche Token-Dienste bitte nicht verwenden: Die sähen, welche Videos deine Instanz abruft.

Provider-Image und yt-dlp-Plugin sind auf dieselbe Version (2.0.2) gepinnt; bei einem Update beide gemeinsam anheben.

## Konfiguration

| Variable | Standard | Beschreibung |
|---|---|---|
| `DATABASE_URL` | – | PostgreSQL-Verbindung |
| `APP_SECRET` | – | Schlüssel für die Verschlüsselung der Google-Tokens (**setzen!**) |
| `PUBLIC_URL` | `http://localhost:3000` | Öffentliche URL (Cookies, OAuth-Redirect) |
| `REGISTRATION` | `closed` | `open` = jeder darf sich registrieren |
| `YT_LANG` / `YT_REGION` | `de` / `DE` | Sprache und Region der YouTube-Metadaten |
| `YT_CLIENTS` | `VISIONOS,IOS,ANDROID_VR,TV_SIMPLY` | Reihenfolge der InnerTube-Clients |
| `YT_PROXY` | – | HTTP(S)-Proxy für den gesamten YouTube-Verkehr |
| `YTDLP_ENABLED` | `true` | yt-dlp als Fallback |
| `FEED_REFRESH_MINUTES` | `30` | Abfrageintervall der Abo-Feeds |
| `TRUST_PROXY` | `loopback,linklocal,uniquelocal` | Proxys, deren `X-Forwarded-For` geglaubt wird |
| `API_RATE_LIMIT` | `120` | YouTube-Anfragen pro Minute und Benutzer |
| `SPONSORBLOCK_API` | `https://sponsor.ajay.app` | Eigene SponsorBlock-Instanz möglich (auch für DeArrow-Titel) |
| `DEARROW_THUMB_API` | `https://dearrow-thumb.ajay.app` | DeArrow-Thumbnail-Server |
| `POT_PROVIDER_URL` | – | PO-Token-Provider, z. B. `http://pot-provider:4416` |
| `RYD_API` | `https://returnyoutubedislikeapi.com` | Return-YouTube-Dislike-API |
| `GOOGLE_CLIENT_ID` / `_SECRET` | – | Optional, für Likes, Kommentare und Live-Chat |
| `ARCHIVE_DIR` | `/data/archive` (Docker) | Ablage für Archiv und Downloads |
| `ARCHIVE_DEFAULT_QUOTA_GB` | `10` | Startwert des Standard-Kontingents (danach in der Verwaltung änderbar) |
| `ARCHIVE_CONCURRENCY` | `1` | Gleichzeitige yt-dlp-Downloads |
| `ARCHIVE_MIN_FREE_GB` | `5` | So viel Speicherplatz bleibt auf dem Datenträger immer frei |
| `DOWNLOAD_LIMIT_GB` | `20` | Maximale Größe der bereitliegenden Downloads pro Benutzer |
| `DOWNLOAD_KEEP_HOURS` | `6` | So lange bleibt eine für „Herunterladen“ vorbereitete Datei auf dem Server |
| `VPN_CONTROL_URL` / `VPN_CONTROL_API_KEY` | – | gluetun-Steuerserver für automatischen Serverwechsel |
| `VPN_AUTO_ROTATE` | `true` | Bei Bot-Prüfungen automatisch wechseln |
| `VPN_ROTATE_COOLDOWN_MINUTES` | `10` | Mindestabstand zwischen automatischen Wechseln |
| `VPN_BOT_THRESHOLD` | `3` | Bot-Prüfungen in Folge bis zum Wechsel |
| `VPN_MAX_ATTEMPTS` | `5` | Serverwechsel pro Rotation, bis einer den Test besteht |
| `VPN_CHECK_MINUTES` | `15` | Abstand der Hintergrundprüfung der aktuellen IP (`0` = aus) |
| `VPN_CHECK_VIDEO` | `jNQXAC9IVRw` | Testvideo, falls Videos aus dem Verlauf kein Ergebnis liefern |

### Google-Konto (optional)

1. In der [Google Cloud Console](https://console.cloud.google.com/) ein Projekt anlegen und die **YouTube Data API v3** aktivieren.
2. Einen OAuth-Client vom Typ *Webanwendung* erstellen, Redirect-URI: `${PUBLIC_URL}/api/google/callback`.
3. `GOOGLE_CLIENT_ID` und `GOOGLE_CLIENT_SECRET` setzen. Zum Kommentieren braucht das verknüpfte Konto einen [YouTube-Kanal](https://www.youtube.com/create_channel). Solange die App im Testmodus ist, die Google-Konten der Benutzer als Testnutzer eintragen.
4. Jeder Benutzer verknüpft sein Konto selbst unter *Einstellungen → Konto*.

Likes landen immer in der lokalen Playlist „Mag ich“. Mit verknüpftem Konto werden sie zusätzlich auf YouTube gesetzt. Kontingent: 10.000 Einheiten pro Tag und Projekt (ein Like = 50, ein Kommentar = 50).

## KI-Assistenten (MCP)

Selftube ist zugleich ein [MCP-Server](https://modelcontextprotocol.io/) unter `/mcp` (Streamable HTTP). Jeder Benutzer legt unter *Einstellungen → Konto → KI-Assistenten* eigene Zugriffe an, wahlweise nur zum Lesen. Für Claude Code:

```bash
claude mcp add --transport http --scope user selftube https://tube.example.org/mcp --header "Authorization: Bearer <Token>"
```

- **Lesen:** Suche, Videodetails, Transkripte, Kommentare, Kanäle, Abo-Feed, Abos, Verlauf, Statistik, Playlists.
- **Ändern** (nur mit dieser Berechtigung): Playlists anlegen, Videos hinzufügen und entfernen, Kanäle abonnieren und abbestellen. Auf YouTube selbst wird nichts geschrieben.
- Die Anmeldung läuft über das Token im `Authorization`-Header. Clients, die zwingend OAuth verlangen, werden nicht unterstützt.
- Was ein Assistent abruft, sieht auch dessen Anbieter. Steht vor Selftube ein Proxy mit eigener Anmeldung (z. B. Authentik), muss `/mcp` davon ausgenommen sein.

## Takeout-Import

1. [takeout.google.com](https://takeout.google.com/) → nur **YouTube und YouTube Music** auswählen.
2. Unter „Mehrere Formate“ für den Verlauf **JSON** wählen (HTML geht auch). Die hochgeladenen Videos selbst brauchst du nicht.
3. Das ZIP unter *Einstellungen → Import* hochladen. Mehrteilige Exporte kannst du zusammen hochladen.

Dateien werden am Inhalt erkannt, nicht am (übersetzten) Namen. Mehrfaches Importieren erzeugt keine Duplikate. Takeout enthält keine Abspielpositionen; importierte Videos tauchen deshalb im Verlauf ohne Fortschrittsbalken auf. Titel von Playlist-Videos werden im Hintergrund nachgeladen. Eigene Kommentare erscheinen unter *Meine Kommentare*; Kommentare zu Community-Beiträgen werden ausgelassen.

## Entwicklung

```bash
npm install
docker run -d --name selftube-db -e POSTGRES_USER=selftube -e POSTGRES_PASSWORD=selftube -e POSTGRES_DB=selftube -p 5432:5432 postgres:18-alpine
npm run dev:server   # API auf :3000 (PORT=3300 für den Vite-Proxy-Standard)
npm run dev:web      # Vite auf :5173, leitet /api, /vp, /img an API_URL weiter
npm test             # Parser- und Manifest-Tests
```

Projektstruktur:

```
server/src
  index.ts            Fastify-Setup, Static-Hosting, Migrationen, Scheduler
  auth.ts             Login, Sessions (argon2, httpOnly-Cookie), Admin-API
  settings.ts         Benutzer-Einstellungen (zod-Schema mit Standardwerten)
  library.ts          gemeinsame DB-Helfer (Videos merken, Fortschritt anhängen)
  routes/             media (Streams, Proxy, Kommentare, SponsorBlock), browse, library, imports, google
  yt/                 client (InnerTube), streams (Fallback-Kette, DASH/HLS), feeds (RSS + Jobs), info, normalize
  import/             Takeout-Parser (mit Tests) und Import-Job
  migrations/         SQL-Migrationen
web/src
  components/         Layout, Player (Shaka + eigene Controls), VideoCard, Dialoge
  pages/              Startseite, Watch, Shorts, Suche, Kanal, Verlauf, Playlists, Einstellungen
```

## Releases & Docker-Images

Ein neuer Git-Tag `vX.Y.Z` startet [`.github/workflows/release.yml`](.github/workflows/release.yml):

1. Typecheck, Tests und Build
2. Docker-Image nach `ghcr.io/<owner>/<repo>` mit den Tags `X.Y.Z` und – wenn es die höchste stabile Version ist – `X.Y` und `latest`
3. GitHub-Release mit automatisch erzeugten Release-Notes

```bash
git tag v0.1.0 && git push origin v0.1.0
```

Tags wie `v1.0.0-rc.1` werden als Pre-Release veröffentlicht und bekommen kein `latest`. Ein nachträglicher Fix-Tag für eine ältere Version (z. B. `v1.2.1` nach `v1.3.0`) verschiebt `latest` ebenfalls nicht.

Fertiges Image statt eigenem Build: in `docker-compose.yml` `build: .` durch `image: ghcr.io/<owner>/<repo>:latest` ersetzen.

## Lizenz

AGPL-3.0
