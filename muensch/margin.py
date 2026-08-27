# ============================================================
#  Serverseitige Margenberechnung
#
#  Ablage:  apps/muensch/muensch/margin.py
#
#  In hooks.py ergänzen:
#
#      doc_events = {
#          "Quotation":     {"validate": "muensch.margin.berechne_marge"},
#          "Sales Order":   {"validate": "muensch.margin.berechne_marge"},
#          "Sales Invoice": {"validate": "muensch.margin.berechne_marge"},
#      }
#
#  Danach: bench --site muensch.at clear-cache && bench restart
#
#  Warum serverseitig:
#  Das Client Script sorgt nur für die Anzeige beim Tippen. Verbindlich
#  gesetzt werden die Werte hier - bei jedem Speichern, unabhängig davon,
#  ob und wann im Browser ein Event gefeuert hat. Damit sind auch Belege
#  korrekt, die per API, Import, Duplizieren oder über "Auftrag aus
#  Angebot erstellen" entstehen.
# ============================================================

import frappe
from frappe.utils import flt


def berechne_marge(doc, method=None):
	"""validate-Hook für Quotation, Sales Order und Sales Invoice."""
	ek = 0.0
	umsatz = 0.0

	for row in doc.get("items") or []:
		# Menge in Lagereinheiten - der EK-Preis ist pro Lagereinheit hinterlegt
		menge = flt(row.get("stock_qty")) or flt(row.get("qty")) * (
			flt(row.get("conversion_factor")) or 1
		)
		ek += flt(row.get("custom_ek_preis")) * menge
		# base_* = Firmenwährung, net_* = ohne Steuern, nach Rabatt
		umsatz += flt(row.get("base_net_amount")) or flt(row.get("base_amount"))

	doc.custom_ek = flt(ek, doc.precision("custom_ek"))
	doc.custom_gewinn = flt(umsatz - doc.custom_ek, doc.precision("custom_gewinn"))

	basis = umsatz if _marge_vom_umsatz() else doc.custom_ek
	doc.custom_marge = (
		flt((doc.custom_gewinn / basis) * 100, doc.precision("custom_marge")) if basis else 0.0
	)


def _marge_vom_umsatz():
	"""True = Handelsspanne (Gewinn / Umsatz), False = Aufschlag (Gewinn / EK)."""
	wert = frappe.db.get_single_value("Selling Settings", "custom_marge_vom_umsatz")
	# Nicht gesetztes Feld -> Handelsspanne als Vorgabe
	return True if wert is None else bool(int(wert))
