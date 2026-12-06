# Stream Deck Mini → Docker Compose

Jede Taste steht für ein Compose-Projekt. Ein Druck startet es mit `docker compose up -d`,
der nächste Druck fährt es mit `docker compose down` herunter (Volumes bleiben erhalten).
Läuft ein Projekt, steht unten auf der Taste sein Speicherverbrauch (alle Container zusammen, aus `docker stats`).

```
[1] [2] [3]        Tasten 1–5: Projekte der Seite (Seite 1: Plätze 1–5, Seite 2: 6–10 … bis Platz 50)
[4] [5] [⇥]        Taste 6: blättern
```

Auf freien Plätzen einer Projektseite wohnt die Katze aus dem Bildschirmschoner – ohne Wohnung, auf Schwarz:
sie sitzt, putzt sich, döst, wälzt sich, schläft, kratzt an der Scheibe und geht oder springt zu einem anderen
freien Platz. Unterwegs läuft sie sichtbar über belegte Tasten; liegt oder sitzt sie, dann nur auf freien. Wird ihr Platz belegt, sucht sie sich einen neuen.
Es ist immer dieselbe Katze: Endet der Bildschirmschoner, verschwindet nur die Wohnung – ist in ihrer Reihe ein
Platz frei, geht sie dorthin, sonst läuft sie hinaus und kommt auf derselben Seite wieder herein, in der Reihe, wo
ein Platz frei ist (schläft sie, schläft sie weiter). Zeigt eine Seite keinen freien Platz (Detailseite,
Docker-Übersicht, volle Seite), läuft sie hinaus; ist wieder einer frei, kommt sie nach ein paar Sekunden hereingerannt. Nach dem Start der App ist sie noch nicht da: Sie kommt erst nach 20–60 Sekunden (mit freier Taste) herein. Kommt der
Bildschirmschoner, erscheint die Wohnung um sie herum.
Abschalten: `"freeKeyCat": false` in config.json (Voreinstellung `true`) – dann gibt es die Katze nur im Bildschirmschoner; beim Beenden läuft sie hinaus.

Taste 6 (rechts unten) blättert immer (beim Loslassen). Hält man sie 0,7 s gedrückt und lässt los („Auto aus“ bzw.
„Auto an“ steht unten), schaltet sie den automatischen Bildschirmschoner aus bzw. wieder ein (statt „Seite“ steht dann
gelb „Schoner aus“). Bei gesperrtem Bildschirm kommt er trotzdem. Die Einstellung gilt bis zum nächsten langen Druck
oder Neustart des Programms. Hält man sie doppelt so lang (1,4 s, zweiter Balken voll), startet sofort ein
Bildschirmschoner mit dem nächsten Effekt – jedes Mal der folgende, der Reihe nach durch alle eingeschalteten. Er
bleibt, bis eine Taste gedrückt wird, und ist danach auch der Effekt für den automatischen Start (vor
`screensaver.effect` aus config.json, auch vor `random`) – bis zum Neustart des Programms oder bis
`screensaver.effect` in config.json geändert wird. Es gibt so viele Projektseiten, wie der höchste belegte Platz braucht, und
als letzte Seite die Docker-Übersicht: laufende Container (von allen), RAM aller Container (von der Maschine),
CPU aller Container, der größte Container und der Plattenplatz von Docker (Images, Volumes, Cache).
Ein Druck auf „Container“ öffnet eine Detailseite mit allen Containern (auch gestoppten), der zuletzt gestartete
zuerst, darüber klein das Compose-Projekt. Bedienung wie bei den Diensten eines Projekts (siehe unten).
Namen, die auch in der kleinsten Schrift nicht auf eine Taste passen, laufen langsam hin und her, statt abgeschnitten zu werden.
Die Blättertaste zeigt die Seite („2/3“) und je Seite einen Punkt (für die Übersicht ein kleines Balkendiagramm):
grün, wenn dort etwas läuft, gelb, wenn
gerade etwas startet oder stoppt, rot bei einem Fehler. Beim Blättern schieben sich die Tasten zur Seite.

| Farbe | Bedeutung | Druck bewirkt |
|---|---|---|
| schwarz, grau ▶ | aus | `up -d` |
| grün ■ | alles läuft | `down` |
| orange ■ | nur ein Teil der Dienste läuft (z. B. einer gestoppt oder abgestürzt), unten „2/3“ | `down` |
| schwarz, Ladering | startet/stoppt gerade | nichts |

Jeder Wechsel ist animiert: beim Starten schrumpft ▶ und der Ladering wächst heraus, danach breitet sich das Grün als Kreis aus der Mitte aus; beim Stoppen zieht sich das Grün in die Mitte zusammen, danach wird aus dem Ladering wieder ▶.
| rot ! | Fehler (Details im Log) | Status neu prüfen |

**Lange drücken** (0,7 s, unten füllt sich ein blauer Balken). Tasten mit langer Aktion lösen die normale Aktion
deshalb erst beim Loslassen aus.

- **Rote Projekttaste:** öffnet die Logs auf dem PC (Konsole-Fenster mit `docker compose logs -f`, die Fehlermeldung rot darüber).
- **Andere Projekttaste:** öffnet die Detailseite des Projekts (sie zoomt auf bzw. beim Verlassen wieder zu – Blättern schiebt dagegen zur Seite). Dort steht auf jeder Taste ein Dienst
  (grün läuft, mit Speicher; rot abgestürzt, mit der letzten Logzeile; schwarz aus).
  Kurz drücken stoppt diesen einen Dienst, wenn er läuft (■), sonst startet er ihn (▶). Lang drücken (0,7 s) öffnet
  seine Logs auf dem PC. Läuft er, gibt es eine zweite Stufe: Nach 0,7 s steht „Logs“ auf der Taste (jetzt
  loslassen = Logs), weiter halten bis 1,4 s (der Balken wird orange, „Shell“) öffnet eine Shell im Container
  (`docker compose exec`, bash wenn vorhanden, sonst sh).
  Taste 6 blättert bei mehr als 5 Diensten durch deren Seiten (nach der letzten wieder die erste);
  erst lang gedrückt führt sie zurück.

## Belegen

```bash
node index.js set 1 ~/projects/mein-projekt
node index.js set 2 ~/projects/x/infra/compose --file docker-compose.dev.yml --name "SaaS dev"
node index.js set 3 ~/projects/y --env .env.local
node index.js set 4 ~/projects/museumhub --file infra/compose/docker-compose.dev.yml --env .env   # wie "npm run infra:up"
node index.js set 7 ~/projects/z      # Platz 7 = Seite 2, Taste 2
node index.js unset 3
node index.js list        # Belegung + aktueller Status
node index.js --help      # alle Befehle und Optionen
node index.js preview     # Tasten als preview.png, ohne Gerät (--page 2 für Seite 2)
```

Oder direkt `config.json` bearbeiten. Der laufende Dienst übernimmt Änderungen sofort.
`config.json` ist nicht im Repository (lokale Pfade); als Vorlage mit allen Einstellungen dient
`config.example.json`: `cp config.example.json config.json`. Ohne `config.json` gelten die Standardwerte, und
`set` legt sie beim ersten Belegen an.

## Bildschirmschoner

Nach `afterSeconds` ohne Tastendruck läuft eine Animation über alle 6 Tasten, gedimmt auf `brightness`.
Helligkeit (0–100) gibt es dreimal: `brightness` oben in config.json für die Tasten, `screensaver.brightness` für den
Bildschirmschoner und `lockedBrightness` für die Zeit, in der der Bildschirm gesperrt ist (Standard 30).
Ist der Bildschirm länger als `lockedOffMinutes` gesperrt (Standard 60, `0` = nie), geht das Display ganz aus
(Helligkeit 0, es wird nichts mehr gezeichnet); beim Entsperren ist es sofort wieder da. Ein Tastendruck schaltet es
auch gesperrt wieder ein (er löst sonst nichts aus) – 2 Minuten nach dem letzten Druck geht es wieder aus.
Ist der Bildschirm gesperrt (KDE, GNOME …: über `org.freedesktop.ScreenSaver` auf dem Session-D-Bus), sind die Tasten aus: kein Projekt wird gestartet oder gestoppt, ein Statuswechsel weckt das Deck nicht, und der Bildschirmschoner geht an bzw. bleibt beim gerade laufenden Effekt (bei `random` wird während der Sperre nicht gewechselt). Ist es die Katze, legt sie sich schlafen (unten im Körbchen, oben auf dem Regal) und schläft, bis entsperrt wird – nur ganz selten (alle 8–25 Minuten) wacht sie auf, streckt sich, gähnt, sucht sich einen anderen Platz (auf dem Regal, im Körbchen oder auf einer anderen freien Taste) und schläft dort weiter. Nach dem Entsperren läuft der Bildschirmschoner weiter, bis eine Taste gedrückt wird – die Katze schläft meist noch eine Weile weiter (Dauer wie ein normaler Schlaf, je nach `catCalm`), nur manchmal wacht sie davon gleich auf, streckt sich und gähnt.

Der erste Druck weckt nur auf und löst nichts aus. Bei der Katze (`cat`) sind die Tasten dann sofort wieder zu sehen, die Katze rennt noch über sie hinweg aus dem Bild. Ändert sich der Status eines Projekts, wacht das Deck
von selbst auf. Solange ein Projekt startet oder stoppt, bleibt der Schoner aus.

```json
"screensaver": { "afterSeconds": 5, "effect": "random", "rotateSeconds": 10, "disabled": ["snake"], "brightness": 30, "fps": 20, "catCalm": 2 }
```

Effekte (einzelne lassen sich mit `"disabled": [...]` aus dem Wechsel nehmen):
- `matrix`: Ziffernregen
- `clock`: Uhr und Datum
- `aquarium`: eingerichtetes Aquarium (Seegras, Felshöhle, Burg, Anemone, Koralle, Schatzkiste, Pflanze – alles ganz in einer Taste). Doktorfische, Skalar, Goldfisch und Kugelfisch ziehen ihre Bahnen und drehen sich dabei richtig um, ein Neonschwarm folgt seinem Anführer, die Clownfische bleiben bei ihrer Anemone, das Seepferdchen beim Seegras. Der Kugelfisch bläht sich ab und zu auf, die Qualle pumpt sich hoch, die Krabbe läuft seitwärts über den Sand und versteckt sich in der Felshöhle, die Pflanzen wiegen sich. Aus der Höhle perlt Luft, die Schatzkiste geht ab und zu auf und sprudelt, manchmal sinkt Futter herab und die Fische holen es sich, selten kriecht eine Schnecke vorn über die Scheibe. Licht nach der Uhrzeit: an von 7:45 bis 21:30 mit Dämmerung davor und danach, nachts dunkelblau, die Fische ruhig und weiter unten, Qualle und Neons leuchten. Eigenständig in `lib/aquarium.js` mit KI-Grafiken (`lib/assets/aquarium*.png`; Quellbilder und Bauskript in `art/aquarium/`). Andere Zeit ausprobieren: `AQUARIUM_TIME=2026-12-06T23:00:00+01:00 node index.js preview -s aquarium`
- `cat`: eine Katze in einem gemütlichen Wohnzimmer (Tapete, Regal, Fenster mit Vorhängen, Stehlampe, Körbchen, Kratzbaum, Teppich). Nach der echten Uhrzeit in Wien: Himmel im Fenster mit Sonne, Mond, Sternen und Nachbardächern, nachts wird das Zimmer dunkel, abends brennt die Stehlampe, und zwischen 23:30 und 6:30 ist die Katze ruhiger. Sie stromert über die Tasten, springt zwischen Regal und Boden, putzt sich, wälzt sich, schläft, schaut aus dem Fenster, trinkt aus ihrer Schüssel, jagt ab und zu eine Maus, gähnt, legt den Kopf schief, zuckt mit dem Ohr, schläft im Körbchen und schnurrt (Herzchen), kratzt am Kratzbaum, jagt ein Wollknäuel und schubst die Tasse vom Regal (die steht nach ein paar Minuten wieder oben). Manchmal geht sie aus dem Bild und kommt nach einer Weile wieder – gemütlich in einer der Reihen oder unten im Galopp hinter der Maus her, die gerade noch ins Loch entwischt. Ab und zu durchbricht sie die vierte Wand: dreht sich zum Betrachter, miaut, stellt sich an die „Scheibe“ und kratzt an den Tasten – Kratzspuren und Pfotenabdrücke bleiben eine Weile auf dem Glas. Schläft sie gerade, wenn du eine Taste drückst, rennt sie nicht davon: der Schoner endet sofort, und wenn er wieder angeht, schläft sie noch an derselben Stelle. Vorführung aller Abläufe der Reihe nach, mit der Tageszeit im Zeitraffer (ein Tag in 10 Minuten): `node index.js --screensaver-now --effect cat --demo`. `catCalm` legt fest, wie gemütlich sie ist. Eigenständig in `lib/cat.js` mit eigenen KI-Grafiken (`lib/assets/cat*.png`; Quellbilder und Bauskript in `art/cat/`). Sie hieß eine Zeit lang `cat2`; steht in `config.json` oder bei `--effect` noch `cat2`, wird `cat` daraus. Andere Zeit ausprobieren: `CAT_TIME=2026-12-06T20:00:00+01:00 node index.js preview -s cat`
- `koala`: eine Koala-Mutter mit Baby im Eukalyptusbaum – schläft tagsüber fast nur (in der Astgabel oder an den Stamm geklammert), nachts frisst sie Blätter, klettert und spaziert; das Baby reitet auf ihrem Rücken oder tapst daneben herum, tagsüber weckt sie ab und zu ein Vogel. Der Himmel folgt der echten Uhrzeit in Wien (Sonnenauf- und -untergang, Dämmerung, Mond mit Phase, Sterne, Sternschnuppen). Eigenständig in `lib/koala.js` mit eigenen KI-Grafiken (`lib/assets/koala.png`, `koala-tree.png`). Zum Ausprobieren einer anderen Tageszeit: `KOALA_TIME=2026-12-05T16:10:00+01:00 node index.js preview -s koala`
- `winter`: verschneite Weihnachtslandschaft mit Alpendorf, und es schneit: Flocken in drei Tiefen, Wetter wechselt zwischen klar, Rieseln und Schneetreiben mit Windböen, Neuschnee sammelt sich vorne an, Schnee rutscht von Dächern, Schornsteine rauchen. Nach der echten Uhrzeit in Wien: Himmel, Fensterlichter (jedes Fenster eigene Zeiten), Christbaumlichter in der Adventzeit; tagsüber Rodler, Eisläuferin, Pferdeschlitten und ein Schneemann, der vormittags gebaut wird; nachts ein Fuchs, dessen Spuren zuschneien. Krampus und Nikolo am 5./6. Dezember, das Christkind am Heiligen Abend, Feuerwerk zu Silvester. Eigenständig in `lib/winter.js` mit eigenen KI-Grafiken (`lib/assets/winter*.png`; Quellbilder und Bauskript in `art/winter/`, das die Gebäude so aufstellt, dass keines in einen Tastenzwischenraum fällt). Andere Zeit ausprobieren: `WINTER_TIME=2026-12-24T18:00:00+01:00 node index.js preview -s winter`
- `snow`: Schneefall, unten bleibt Schnee liegen und taut irgendwann weg
- `snake`: Snake, das sich selbst spielt
- dazu Effekte aus Plugins (siehe unten), z. B. `hochzeit`
- `random`: alle obigen (samt Plugins) im Wechsel, alle `rotateSeconds` Sekunden der nächste (gemischte Reihenfolge, keiner zweimal direkt hintereinander; `0` = nur beim Einschlafen wechseln) `afterSeconds: 0` schaltet ihn ab.

`catCalm` legt fest, wie gemütlich die Katze ist: `1` lebhaft (viel unterwegs), `2` gemütlich (Standard: längere Ruhephasen, sitzen → putzen → hinlegen → schlafen, dazwischen blinzeln und zum Betrachter schauen), `3` sehr faul. Änderungen wirken sofort, auch beim laufenden Bildschirmschoner.

```bash
node index.js --screensaver-now --effect matrix   # sofort zeigen
node index.js preview -s clock                     # als PNG, ohne Gerät
node index.js window --effect cat --demo          # im Browser-Fenster, ohne Gerät
```

Fenstermodus (`node index.js window`): zeigt die 6 Tasten wie am Stream Deck im Browser unter http://localhost:8765/ (nur auf diesem Rechner erreichbar) und öffnet ihn selbst (`--no-open` unterdrückt das). Ein Klick auf eine Taste wirkt wie ein Tastendruck: die Katze rennt davon, dann erscheinen die normalen Tastenbilder mit echtem Status, nach 10 s ohne Klick kommt der Bildschirmschoner wieder. Projekte werden dabei nie gestartet oder gestoppt. Unter dem Bild lassen sich Effekt und Vorführung umschalten. Optionen: `--effect`, `--demo`, `--port`, `--scale` (Vergrößerung, Standard 4). Läuft auch parallel zum Dienst am Gerät.

Gemessen am Mini (Firmware 3.03): rund 220 Tastenbilder/s, also 37 Bilder/s wenn alle 6 Tasten animiert sind.

### Plugins

Zusätzliche Bildschirmschoner liegen in `plugins/<ordner>/index.js` und werden beim Start geladen (im Log:
„Plugins: …“). Das Programm braucht keines: Ordner löschen, und der Effekt ist weg. Steht er dann noch in
`screensaver.effect`, kommt ein Hinweis im Log und es läuft `random`; in `disabled` wird er einfach übergangen.
Ein Plugin exportiert `{ name, label, effect(ctx, layout, options) }` – dieselbe Schnittstelle wie die eingebauten
Effekte: `effect` bekommt den Zeichenkontext fürs ganze Panel (272 × 176 px, Tasten bei x 0/96/192 und y 0/96, je
80 px, die Zwischenräume sieht man nicht) und liefert `draw(t)` (t = ms seit Start). Der Name gilt dann überall
wie ein eingebauter Effekt (`screensaver.effect`, `disabled`, `--effect`, `random`, Blättertaste doppelt lang).
Der Ordner `plugins/` ist nicht im Repository (`.gitignore`): Plugins werden separat dazugelegt.

- `hochzeit` (`plugins/hochzeit/`): ein Hochzeitstag im Schlossgarten im Stil von hochzeit.click (Weiß und Gold,
  Logo), als Geschichte in einer Schleife von 2 Minuten. Morgens wartet der Bräutigam am Blumenbogen, die Braut kommt
  unter Blütenblättern, Kuss mit Blitzlicht, Konfetti und Tauben. Mittags zieht ein Flugzeug das hochzeit.click-Banner
  über den Himmel, Ballons steigen, das Paar geht zur Torte. Abends Sonnenuntergang, die goldenen Lichterketten gehen
  an, Hochzeitswalzer. Nachts Feuerwerk in Gold und Weiß – eines zeichnet den Ring aus dem Logo – und noch ein
  Bannerflug, dann holt das Hochzeitsauto das Paar ab. Grafiken in `plugins/hochzeit/assets/` (Quellbilder und
  Bauskript in `plugins/hochzeit/art/`). Ab einer bestimmten Stelle ausprobieren:
  `HOCHZEIT_T=80 node index.js --screensaver-now --effect hochzeit`

## Starten

Vorher OpenDeck beenden: Laufen beide, schreiben sie gleichzeitig auf das Gerät.

```bash
node index.js                                   # im Terminal, Strg+C beendet

# als Dienst, der beim Anmelden startet:
systemctl --user enable --now ~/projects/StreamDeckMini/streamdeck-compose.service
journalctl --user -u streamdeck-compose -f      # Log
```

Der Dienst läuft ohne die Umgebungsvariablen deiner Shell. Braucht ein Projekt welche,
gehören sie in eine `.env` im Projektordner oder werden mit `--env` (kurz `-e`) angegeben.

Beim Beenden (Strg+C, `systemctl --user stop`) zeigt das Deck ein Abschiedsbild: Nachthimmel mit Mond, die Katze
schläft, daneben „App beendet“. Es bleibt stehen, bis die App wieder startet oder das Deck zurückgesetzt wird
(Ausstecken, Neustart, Ruhezustand – dann kommt das Elgato-Logo). Einstellbar mit `onExit` in config.json:
`"goodbye"` (Standard), `"off"` (Display aus) oder `"logo"` (Elgato-Logo). Wird die App hart beendet (`kill -9`,
Absturz), bleibt das letzte Bild stehen.

## Automatisch starten

Als systemd-Benutzerdienst startet das Programm mit der KDE-Sitzung und endet beim Abmelden
(Unit-Datei: `systemd/streamdeck-mini.service`):

```bash
systemctl --user link ~/projects/StreamDeckMini/systemd/streamdeck-mini.service
systemctl --user enable --now streamdeck-mini.service
journalctl --user -u streamdeck-mini -f      # Log
systemctl --user restart streamdeck-mini     # nach einem Update
```

Nicht gleichzeitig ein zweites `node index.js` von Hand starten – beide würden um das Gerät streiten.

Ein Docker-Container ist dafür ungeeignet: Er bräuchte das USB-Gerät (dessen `/dev/hidraw*`-Nummer sich beim
Ein- und Ausstecken ändert), den Docker-Socket, die Projektordner unter denselben Pfaden und die Sitzungs-D-Bus für
die Bildschirmsperre – und die gibt es erst nach dem Anmelden, nicht beim Systemstart.
