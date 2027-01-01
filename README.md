# muensch — Kalkulation & Druckhilfen für ERPNext

Bündelt zwei Dinge, die bisher als lose Client Scripts und Print-Format-Bastelei
auf jeder Instanz einzeln gepflegt wurden:

- **Wareneinsatz, Marge und Gewinn** auf Angebot, Auftrag und Ausgangsrechnung
- **EPC-QR-Code** als Data-URI statt HTTP-Aufruf (behebt den PDF-Fehler beim Mailversand)

---

## Dateien einsortieren

```
apps/muensch/
└── muensch/
    ├── api.py                        <- neu
    ├── utils.py                      <- der EPC-QR-Helper (bereits vorhanden)
    ├── hooks.py                      <- Inhalt aus hooks_snippet.py ergänzen
    ├── fixtures/
    │   └── custom_field.json         <- neu
    └── public/js/
        ├── muensch.bundle.js         <- neu
        └── margin.js                 <- neu
```

## Installieren

```bash
cd ~/frappe-bench
bench build --app muensch
bench --site muensch.at migrate      # spielt die Custom Fields ein
bench --site muensch.at clear-cache
bench restart
```

`bench migrate` ist der Schritt, der die Fixtures anlegt — nicht `install-app`.

## Einrichten

Verkaufseinstellungen → Abschnitt **Kalkulation / Marge**:

- **Einkaufspreisliste für Margenberechnung** — eine Preisliste mit Typ *Einkauf*,
  z. B. „Standard Buying". Ohne Angabe fällt die Berechnung auf `last_purchase_rate`
  und dann `valuation_rate` zurück.
- **Marge als Handelsspanne** — an: Gewinn / Umsatz. Aus: Gewinn / Wareneinsatz.

---

## WICHTIG vor dem ersten Test

**Die alten Client Scripts löschen.** Unter *Client Script* die Einträge für
Quotation, Sales Order und Sales Invoice deaktivieren oder entfernen.

Laufen alte Script und App gleichzeitig, bricht die JavaScript-Konsole mit
`SyntaxError: Identifier 'MARGE_VOM_UMSATZ' has already been declared` ab —
und dann funktioniert auf dem Formular gar nichts mehr, auch die
ERPNext-Standardlogik nicht.

---

## Wie der EK ermittelt wird

Beim Anlegen einer Position wird `custom_ek_preis` **einmal** befüllt und danach
eingefroren. Ein Angebot vom Jänner behält damit seinen Jänner-EK, auch wenn die
Preisliste sich später ändert. Die Spalte `custom_ek_quelle` dokumentiert, woher
der Wert kam.

Reihenfolge der Quellen:

| # | Quelle | Bemerkung |
|---|---|---|
| 1 | Einkaufspreisliste | Gültigkeitszeitraum und Einheit werden berücksichtigt |
| 2 | `Item.last_purchase_rate` | letzter bezahlter Preis, ignoriert Nebenkosten |
| 3 | `Item.valuation_rate` | Rückfallwert am Artikelstamm |
| 4 | 0 | Zeile wird im Dashboard als „ohne EK-Preis" gemeldet |

Steht ein Artikel mit Preis **0** in der Einkaufspreisliste (z. B. Sammelartikel mit
wechselndem EK), wird nicht auf 2 und 3 zurückgefallen – der EK ist dann von Hand
einzutragen.

Im Formular füllt `margin.js` den EK direkt nach der Artikelauswahl. Beim Speichern
trägt der Server (`margin.py`) fehlende EK-Preise nach, auch bei Belegen aus API,
Import oder „Auftrag aus Angebot". Vorhandene Werte werden nie überschrieben.

Der zurückgegebene Preis ist immer **pro Lagereinheit und in Firmenwährung**.
Fremdwährungs-Preislisten werden über den Einkaufskurs des Belegdatums
umgerechnet, abweichende Einheiten über den Umrechnungsfaktor des Artikels.

Über den Knopf **Kalkulation → EK aus Preisliste neu laden** lassen sich alle
Zeilen eines Entwurfs erzwungenermaßen aktualisieren.

Wird ein EK von Hand geändert, leert das Formular `custom_ek_quelle`.

## VK-Preise neu laden

**Kalkulation → VK aus Preisliste neu laden** holt die Verkaufspreise eines Entwurfs
neu aus der im Beleg gewählten Preisliste. Im Dialog lässt sich wählen, ob Rabatte und
Aufschläge (dazu zählen auch von Hand geänderte Preise) erhalten bleiben. Zeilen ohne
Listenpreis oder mit Listenpreis 0 bleiben unverändert und werden aufgelistet.

## Berechtigungen

Die Felder liegen auf `permlevel 0`, sind also für jeden sichtbar, der den Beleg
sehen darf. Wenn Vertriebsmitarbeiter den Einkaufspreis nicht sehen sollen:
in *Anpassen-Formular* für `custom_ek`, `custom_gewinn`, `custom_marge` und
`custom_ek_preis` die Berechtigungsstufe auf `1` setzen und Lese-/Schreibrechte
auf Stufe 1 nur an die gewünschten Rollen vergeben.

Die Server-Methode `muensch.api.get_ek_rates` prüft Leserechte auf *Item Price*
und liefert sonst ein leeres Ergebnis — das Formular bleibt bedienbar, der EK
bleibt leer.

## Offener Punkt: eigene Arbeitszeit

Positionen aus der Zeiterfassung haben keinen EK aus einer Preisliste — die
tatsächlichen Kosten stehen im Timesheet als `total_costing_amount`, gespeist aus
*Activity Cost* (Kostensatz je Mitarbeiter und Aktivitätstyp). Solche Zeilen
gehen aktuell mit 0 in den Wareneinsatz und lassen die Marge zu gut aussehen.
Das Dashboard weist sie aus.
