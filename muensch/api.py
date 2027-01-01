# ============================================================
#  Einkaufspreis-Ermittlung für die Margenberechnung
#
#  Liefert je Artikel den EK pro LAGER-Einheit in FIRMENWÄHRUNG.
#  Beides ist wichtig, weil die Client-Seite mit stock_qty rechnet
#  und die Margenfelder in Firmenwährung geführt werden.
#
#  Reihenfolge der Quellen:
#    1. Einkaufspreisliste  (Selling Settings -> custom_ek_price_list)
#    2. Item.last_purchase_rate
#    3. Item.valuation_rate
#    4. 0
#
#  Ein Preislisteneintrag mit 0 gilt als bewusste Angabe (z.B. Sammelartikel
#  mit wechselndem EK) - dann wird NICHT auf 2. und 3. zurückgefallen.
#
#  Der ermittelte Wert wird auf der Belegposition in custom_ek_preis
#  gespeichert und dort eingefroren. Spätere Preislistenänderungen
#  verändern also keine bestehenden Belege mehr - genau das will man
#  bei Angeboten und Aufträgen.
# ============================================================

from datetime import date

import frappe
from frappe.utils import flt, getdate, nowdate


def get_ek_price_list():
	"""Die für die Kalkulation hinterlegte Einkaufspreisliste."""
	return frappe.db.get_single_value("Selling Settings", "custom_ek_price_list")


@frappe.whitelist()
def get_ek_rates(
	items: str | list, company: str | None = None, transaction_date: str | date | None = None
) -> dict:
	"""items: [{"item_code": "..."}, ...]

	Rückgabe: {"ARTIKEL": {"rate": 12.34, "source": "Preisliste"}, ...}

	Wer Item Price nicht lesen darf, bekommt ein leeres Ergebnis statt
	einer Exception - sonst würde das Formular für Vertriebsrollen ohne
	Einkaufsrechte komplett blockieren.
	"""
	if not frappe.has_permission("Item Price", "read"):
		return {}

	items = frappe.parse_json(items) or []
	stichtag = getdate(transaction_date or nowdate())
	company = company or frappe.defaults.get_user_default("Company")
	company_currency = frappe.get_cached_value("Company", company, "default_currency") if company else None
	price_list = get_ek_price_list()

	out = {}
	for entry in items:
		code = entry.get("item_code")
		if not code or code in out:
			continue
		out[code] = _resolve(code, price_list, stichtag, company_currency, company)
	return out


def _resolve(item_code, price_list, date, company_currency, company):
	if price_list:
		rate, currency, uom = _from_price_list(item_code, price_list, date)
		if rate is not None:
			if not rate:
				return {"rate": 0.0, "source": ""}
			rate = _to_company_currency(rate, currency, company_currency, date)
			rate = _to_stock_uom(item_code, rate, uom)
			return {"rate": flt(rate), "source": "Preisliste"}

	item = (
		frappe.get_cached_value("Item", item_code, ["last_purchase_rate", "valuation_rate"], as_dict=True)
		or {}
	)
	if flt(item.get("last_purchase_rate")):
		return {"rate": flt(item.get("last_purchase_rate")), "source": "Letzter EK"}
	if flt(item.get("valuation_rate")):
		return {"rate": flt(item.get("valuation_rate")), "source": "Wertansatz"}

	return {"rate": 0.0, "source": ""}


def _from_price_list(item_code, price_list, date):
	"""Gültigen Preislisteneintrag zum Stichtag suchen.

	valid_from / valid_upto werden ausgewertet; ohne Angabe gilt der
	Eintrag unbegrenzt. Der jüngste passende gewinnt.
	Ohne passenden Eintrag ist der Preis None (nicht 0).
	"""
	rows = frappe.get_all(
		"Item Price",
		filters={"item_code": item_code, "price_list": price_list, "buying": 1},
		fields=["price_list_rate", "currency", "uom", "valid_from", "valid_upto"],
		order_by="valid_from desc, modified desc",
	)
	for r in rows:
		if r.valid_from and getdate(r.valid_from) > date:
			continue
		if r.valid_upto and getdate(r.valid_upto) < date:
			continue
		return flt(r.price_list_rate), r.currency, r.uom
	return None, None, None


def _to_stock_uom(item_code, rate, uom):
	"""Preis pro Verkaufs-/Einkaufseinheit in Preis pro Lagereinheit umrechnen.

	Ein EK von 120 EUR je Karton bei 12 Stück Umrechnungsfaktor sind
	10 EUR je Stück. Ohne diesen Schritt wäre der Wareneinsatz um den
	Faktor der Einheit daneben.
	"""
	if not uom:
		return rate
	stock_uom = frappe.get_cached_value("Item", item_code, "stock_uom")
	if uom == stock_uom:
		return rate
	cf = frappe.db.get_value("UOM Conversion Detail", {"parent": item_code, "uom": uom}, "conversion_factor")
	return flt(rate) / flt(cf) if flt(cf) else flt(rate)


def _to_company_currency(rate, currency, company_currency, date):
	if not currency or not company_currency or currency == company_currency:
		return rate
	from erpnext.setup.utils import get_exchange_rate

	return flt(rate) * flt(get_exchange_rate(currency, company_currency, date, "for_buying") or 1)


@frappe.whitelist()
def get_vk_rates(
	items: str | list,
	price_list: str,
	customer: str | None = None,
	transaction_date: str | date | None = None,
	plc_conversion_rate: str | float | None = None,
	conversion_rate: str | float | None = None,
) -> dict:
	"""Verkaufspreise je Belegzeile aus der Preisliste, in Belegwährung.

	Rückgabe: {"<Zeilenname>": 12.34, ...} - 0 heißt: kein Preis gefunden.

	Die Suche selbst (Kunde, Gültigkeit, Einheit, Packungsgröße) macht ERPNext.
	Es wird nur gelesen, nie ein Artikelpreis angelegt.
	"""
	from erpnext.stock.get_item_details import get_price_list_rate_for

	frappe.has_permission("Item Price", "read", throw=True)
	if not flt(plc_conversion_rate) or not flt(conversion_rate):
		frappe.throw(frappe._("Im Beleg fehlt ein Wechselkurs."))

	uom_dependant = frappe.get_cached_value("Price List", price_list, "price_not_uom_dependent")
	kurs = flt(plc_conversion_rate) / flt(conversion_rate)

	out = {}
	for entry in frappe.parse_json(items) or []:
		args = frappe._dict(
			entry,
			price_list=price_list,
			customer=customer,
			transaction_date=getdate(transaction_date or nowdate()),
			price_list_uom_dependant=uom_dependant,
		)
		rate = get_price_list_rate_for(args, args.item_code)
		if rate is None:
			vorlage = frappe.get_cached_value("Item", args.item_code, "variant_of")
			if vorlage:
				rate = get_price_list_rate_for(args, vorlage)
		out[args.name] = flt(rate) * kurs
	return out
