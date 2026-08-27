// ============================================================
//  Wareneinsatz / Marge / Gewinn  -  Angebot, Auftrag, Ausgangsrechnung
//
//  Grundlage ist NICHT mehr valuation_rate, sondern das eigene Feld
//  custom_ek_preis auf der Position. Das wird beim Anlegen einer Zeile
//  einmal aus der Einkaufspreisliste befüllt und bleibt danach stehen -
//  auch wenn sich die Preisliste später ändert.
//
//  Vorteil gegenüber valuation_rate:
//    - funktioniert für Nicht-Lagerartikel und Dienstleistungen
//    - wird von ERPNext nicht überschrieben, wenn Artikeldetails neu laden
//    - pro Beleg / Kundenprojekt überschreibbar
//    - der Beleg dokumentiert, mit welchem EK kalkuliert wurde
// ============================================================

frappe.provide("muensch.margin");

muensch.margin = (function () {
	const _registriert = {};
	let _cfg = null;

	function config() {
		if (!_cfg) {
			_cfg = frappe.db
				.get_single_value("Selling Settings", "custom_marge_vom_umsatz")
				.then((v) => ({ marge_vom_umsatz: cint(v) !== 0 }))
				.catch(() => ({ marge_vom_umsatz: true }));
		}
		return _cfg;
	}

	// Wareneinsatz einer Zeile: EK je Lagereinheit x Menge in Lagereinheiten
	function zeilen_ek(row) {
		const ek = flt(row.custom_ek_preis);
		const menge = flt(row.stock_qty) || flt(row.qty) * (flt(row.conversion_factor) || 1);
		return ek * menge;
	}

	async function berechne(frm) {
		const cfg = await config();

		let ek = 0;
		let umsatz = 0;

		(frm.doc.items || []).forEach((row) => {
			ek += zeilen_ek(row);
			// base_* = Firmenwährung, net_* = ohne Steuern, nach Rabatt
			umsatz += flt(row.base_net_amount) || flt(row.base_amount);
		});

		ek = flt(ek, precision("custom_ek"));
		const gewinn = flt(umsatz - ek, precision("custom_gewinn"));
		const basis = cfg.marge_vom_umsatz ? umsatz : ek;
		const marge = basis ? flt((gewinn / basis) * 100, precision("custom_marge")) : 0;

		// Auf gebuchten Belegen nur noch anzeigen. set_value würde den Beleg
		// als "nicht gespeichert" markieren und beim Speichern scheitern.
		if (frm.doc.docstatus === 0) {
			if (flt(frm.doc.custom_ek) !== ek) frm.set_value("custom_ek", ek);
			if (flt(frm.doc.custom_gewinn) !== gewinn) frm.set_value("custom_gewinn", gewinn);
			if (flt(frm.doc.custom_marge) !== marge) frm.set_value("custom_marge", marge);
		}

		hinweis(frm);
	}

	// Positionen ohne EK gehen mit 0 in die Rechnung ein und lassen die
	// Marge zu schön aussehen. Deshalb sichtbar machen statt verschweigen.
	function hinweis(frm) {
		const ohne = (frm.doc.items || [])
			.filter((r) => r.item_code && !flt(r.custom_ek_preis))
			.map((r) => `${r.idx} - ${r.item_code}`);

		frm.dashboard.clear_comment();
		if (ohne.length) {
			frm.dashboard.add_comment(
				__("Ohne EK-Preis, mit 0 kalkuliert: ") + ohne.join(", "),
				"orange",
				true
			);
		}
	}

	// force = true holt auch für Zeilen neu, die bereits einen EK haben
	async function ek_laden(frm, { force = false } = {}) {
		if (frm.doc.docstatus !== 0) return berechne(frm);

		const rows = (frm.doc.items || []).filter(
			(r) => r.item_code && (force || !flt(r.custom_ek_preis))
		);
		if (!rows.length) return berechne(frm);

		let rates = {};
		try {
			rates =
				(await frappe.xcall("muensch.api.get_ek_rates", {
					items: rows.map((r) => ({ item_code: r.item_code })),
					company: frm.doc.company,
					transaction_date: frm.doc.transaction_date || frm.doc.posting_date,
				})) || {};
		} catch (e) {
			// z.B. keine Leseberechtigung auf Item Price -> stumm weiterrechnen
		}

		rows.forEach((r) => {
			const treffer = rates[r.item_code];
			if (!treffer || !flt(treffer.rate)) return;
			frappe.model.set_value(r.doctype, r.name, "custom_ek_preis", flt(treffer.rate));
			frappe.model.set_value(r.doctype, r.name, "custom_ek_quelle", treffer.source || "");
		});

		return berechne(frm);
	}

	function setup(parent_dt, child_dt) {
		if (_registriert[parent_dt]) return;
		_registriert[parent_dt] = true;

		config(); // einmal vorladen, damit validate nicht darauf warten muss

		frappe.ui.form.on(parent_dt, {
			refresh(frm) {
				ek_laden(frm);
				if (frm.doc.docstatus === 0) {
					frm.add_custom_button(
						__("EK aus Preisliste neu laden"),
						() =>
							ek_laden(frm, { force: true }).then(() =>
								frappe.show_alert({
									message: __("EK-Preise aktualisiert"),
									indicator: "green",
								})
							),
						__("Kalkulation")
					);
				}
			},
			onload_post_render: (frm) => ek_laden(frm),
			validate: (frm) => berechne(frm),
			items_add: (frm) => berechne(frm),
			items_remove: (frm) => berechne(frm),
			currency: (frm) => berechne(frm),
			conversion_rate: (frm) => berechne(frm),
			apply_discount_on: (frm) => berechne(frm),
			additional_discount_percentage: (frm) => berechne(frm),
			discount_amount: (frm) => berechne(frm),
		});

		frappe.ui.form.on(child_dt, {
			// ERPNext befüllt die Zeile nach der Artikelauswahl asynchron nach,
			// deshalb der kurze Versatz
			item_code: (frm) => setTimeout(() => ek_laden(frm), 800),
			uom: (frm) => setTimeout(() => ek_laden(frm), 800),
			custom_ek_preis: (frm) => berechne(frm),
			qty: (frm) => berechne(frm),
			rate: (frm) => berechne(frm),
			conversion_factor: (frm) => berechne(frm),
			stock_qty: (frm) => berechne(frm),
			discount_percentage: (frm) => berechne(frm),
			discount_amount: (frm) => berechne(frm),
		});
	}

	return { setup, berechne, ek_laden };
})();

muensch.margin.setup("Quotation", "Quotation Item");
muensch.margin.setup("Sales Order", "Sales Order Item");
muensch.margin.setup("Sales Invoice", "Sales Invoice Item");
