# ============================================================
#  In apps/muensch/muensch/hooks.py ergänzen.
#  Nichts hiervon ersetzt bestehende Zeilen - alles kommt dazu.
#  Falls ein Eintrag bereits auskommentiert vorhanden ist (das
#  Gerüst von "bench new-app" bringt Vorlagen mit), diesen
#  ausfüllen statt einen zweiten anzulegen: die spätere
#  Definition überschreibt sonst die frühere.
# ============================================================

app_include_js = "muensch.bundle.js"

jinja = {"methods": ["muensch.utils.epc_qr_data_uri"]}

fixtures = [
	{
		"dt": "Custom Field",
		"filters": [
			[
				"name",
				"in",
				[
					"Quotation-custom_kalkulation_sb",
					"Quotation-custom_ek",
					"Quotation-custom_gewinn",
					"Quotation-custom_kalkulation_cb",
					"Quotation-custom_marge",
					"Sales Order-custom_kalkulation_sb",
					"Sales Order-custom_ek",
					"Sales Order-custom_gewinn",
					"Sales Order-custom_kalkulation_cb",
					"Sales Order-custom_marge",
					"Sales Invoice-custom_kalkulation_sb",
					"Sales Invoice-custom_ek",
					"Sales Invoice-custom_gewinn",
					"Sales Invoice-custom_kalkulation_cb",
					"Sales Invoice-custom_marge",
					"Quotation Item-custom_ek_preis",
					"Quotation Item-custom_ek_quelle",
					"Sales Order Item-custom_ek_preis",
					"Sales Order Item-custom_ek_quelle",
					"Sales Invoice Item-custom_ek_preis",
					"Sales Invoice Item-custom_ek_quelle",
					"Selling Settings-custom_kalkulation_sb",
					"Selling Settings-custom_ek_price_list",
					"Selling Settings-custom_marge_vom_umsatz",
				],
			]
		],
	}
]
