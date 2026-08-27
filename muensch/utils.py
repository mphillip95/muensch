# ============================================================
#  EPC-QR-Code als Data-URI statt HTTP-Aufruf
#
#  Problem: Die App erpnext-epcqrcode bindet den QR-Code als
#  <img src="/api/method/epcqrcode.generator.get_code?..."> ein.
#  wkhtmltopdf muss dafür eine HTTP-Anfrage zurück in die eigene
#  Instanz stellen. Der Endpunkt ist @frappe.whitelist() ohne
#  allow_guest, braucht also eine Session. Beim Mailversand rendert
#  frappe.attach_print() im Hintergrund-Worker ohne gültige sid
#  -> 403 -> wkhtmltopdf: ContentOperationNotPermittedError
#  -> "PDF generation failed because of broken image links".
#
#  Lösung: das PNG direkt in der Jinja-Umgebung erzeugen und als
#  data:-URI einbetten. Kein Netzwerk, keine Session, kein 403.
#
#  Einbau in einer eigenen App (z.B. "muensch"):
#    1. Datei ablegen als  apps/muensch/muensch/utils.py
#    2. In apps/muensch/muensch/hooks.py ergänzen:
#
#         jinja = {"methods": ["muensch.utils.epc_qr_data_uri"]}
#
#    3. bench --site muensch.at clear-cache && bench restart
#
#  Danach im Druckformat:
#    <img width="110" height="110"
#         src="{{ epc_qr_data_uri(doc.company, doc.name,
#                                 bank_iban, doc.grand_total) }}">
# ============================================================
 
import base64
import io
 
import frappe
from segno import helpers
 
 
def epc_qr_data_uri(name, reference, iban, amount, scale=4, border=0, currency="EUR"):
	"""Liefert einen EPC-QR-Code (SEPA-Überweisung) als data:image/png;base64,...
 
	Gibt bei fehlenden oder ungültigen Eingaben einen leeren String zurück,
	damit ein unvollständiger Beleg nicht das ganze PDF sprengt. Das <img>
	bleibt dann leer - wkhtmltopdf stört sich an src="" nicht.
	"""
	if not (name and iban and amount):
		return ""
 
	try:
		qr = helpers.make_epc_qr(
			name=str(name)[:70],          # EPC-Spezifikation: max. 70 Zeichen
			iban=str(iban).replace(" ", ""),
			amount=float(amount),
			text=str(reference)[:140],    # Verwendungszweck: max. 140 Zeichen
		)
		buf = io.BytesIO()
		qr.save(buf, kind="png", scale=int(scale), border=int(border))
		return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
	except Exception:
		# Ein kaputter QR-Code darf niemals den Rechnungsversand blockieren.
		frappe.log_error(
			title="EPC-QR-Code konnte nicht erzeugt werden",
			message=frappe.get_traceback(),
		)
		return ""
 
 
def get_company_iban(company):
	"""IBAN des Firmenkontos - eindeutig statt "irgendein Bank Account".
 
	Im bisherigen Druckformat stand:
	    frappe.db.get_value("Bank Account", filters={"company": doc.company}, ...)
	Das liefert bei mehreren Konten ein zufälliges. is_company_account grenzt ein.
	"""
	return frappe.db.get_value(
		"Bank Account",
		{"company": company, "is_company_account": 1, "disabled": 0},
		"iban",
		order_by="is_default desc, creation asc",
	)
