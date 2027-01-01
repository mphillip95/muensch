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
			// Während der Abfrage von Hand eingetragen -> nicht überschreiben
			if (!force && flt(r.custom_ek_preis)) return;
			// Merken, damit der custom_ek_preis-Handler das nicht für Handeingabe hält
			r.__ek_auto = flt(treffer.rate);
			frappe.model.set_value(r.doctype, r.name, "custom_ek_preis", flt(treffer.rate));
			frappe.model.set_value(r.doctype, r.name, "custom_ek_quelle", treffer.source || "");
		});

		return berechne(frm);
	}

	// Verkaufspreise aller Zeilen neu aus der Preisliste des Belegs holen.
	// Nicht über cscript.apply_price_list: das setzt Zeilen mit Listenpreis 0
	// (Sammelartikel) auf 0 und kann nebenbei neue Artikelpreise anlegen.
	async function vk_laden(frm, { rabatte_behalten = true } = {}) {
		const doc = frm.doc;
		const rows = (doc.items || []).filter(
			(r) => r.item_code && !r.is_free_item && !flt(r.blanket_order_rate)
		);
		if (!rows.length) return [];

		const kunde =
			doc.doctype === "Quotation"
				? doc.quotation_to === "Customer" && doc.party_name
				: doc.customer;
		const rates = await frappe.xcall("muensch.api.get_vk_rates", {
			items: rows.map((r) => ({
				name: r.name,
				item_code: r.item_code,
				qty: r.qty,
				uom: r.uom,
				stock_uom: r.stock_uom,
				conversion_factor: r.conversion_factor,
				batch_no: r.batch_no,
			})),
			price_list: doc.selling_price_list,
			customer: kunde || null,
			transaction_date: doc.transaction_date || doc.posting_date,
			plc_conversion_rate: doc.plc_conversion_rate,
			conversion_rate: doc.conversion_rate,
		});

		const ohne = [];
		for (const r of rows) {
			const preis = flt(rates[r.name], precision("price_list_rate", r));
			if (!preis) {
				ohne.push(`${r.idx} - ${r.item_code}`);
				continue;
			}
			if (rabatte_behalten) {
				// Rabatt in % gilt weiter, der Betrag wird vom neuen Preis gerechnet
				if (flt(r.price_list_rate) !== preis && flt(r.discount_percentage)) {
					r.discount_amount = 0;
				}
			} else {
				Object.assign(r, {
					discount_percentage: 0,
					discount_amount: 0,
					margin_type: "",
					margin_rate_or_amount: 0,
					rate_with_margin: 0,
				});
			}
			// Löst in ERPNext die Neuberechnung von Preis, Rabatt und Summen aus
			await frappe.model.set_value(r.doctype, r.name, "price_list_rate", preis);
			if (!rabatte_behalten) {
				await frappe.model.set_value(r.doctype, r.name, "rate", preis);
			}
		}
		frm.refresh_field("items");
		await berechne(frm);
		return ohne;
	}

	function vk_dialog(frm) {
		if (!frm.doc.selling_price_list) {
			frappe.msgprint(__("Im Beleg ist keine Preisliste ausgewählt."));
			return;
		}
		frappe.prompt(
			[
				{
					fieldname: "rabatte_behalten",
					fieldtype: "Check",
					default: 1,
					label: __("Rabatte und Aufschläge behalten"),
					description: __(
						"Auch von Hand geänderte Preise speichert ERPNext als Rabatt oder Aufschlag. Ohne Haken gilt überall der reine Listenpreis."
					),
				},
			],
			async (werte) => {
				const ohne = await vk_laden(frm, { rabatte_behalten: !!werte.rabatte_behalten });
				frappe.show_alert({ message: __("VK-Preise aktualisiert"), indicator: "green" });
				if (ohne.length) {
					frappe.msgprint({
						title: __("Ohne Listenpreis, unverändert gelassen"),
						message: ohne.map((t) => frappe.utils.escape_html(t)).join("<br>"),
						indicator: "orange",
					});
				}
			},
			__("VK aus Preisliste {0} neu laden", [frm.doc.selling_price_list]),
			__("Neu laden")
		);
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
					// Gutschriften übernehmen die Preise der Originalrechnung
					if (!frm.doc.is_return) {
						frm.add_custom_button(
							__("VK aus Preisliste neu laden"),
							() => vk_dialog(frm),
							__("Kalkulation")
						);
					}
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
			item_code: (frm, cdt, cdn) => {
				// EK des vorherigen Artikels verwerfen, sonst bliebe er stehen
				frappe.model.set_value(cdt, cdn, { custom_ek_preis: 0, custom_ek_quelle: "" });
				setTimeout(() => ek_laden(frm), 800);
			},
			uom: (frm) => setTimeout(() => ek_laden(frm), 800),
			custom_ek_preis: (frm, cdt, cdn) => {
				// Von Hand geändert -> der Wert stammt nicht mehr aus der Quelle
				const row = frappe.get_doc(cdt, cdn);
				if (row.custom_ek_quelle && flt(row.custom_ek_preis) !== flt(row.__ek_auto)) {
					frappe.model.set_value(cdt, cdn, "custom_ek_quelle", "");
				}
				berechne(frm);
			},
			qty: (frm) => berechne(frm),
			rate: (frm) => berechne(frm),
			conversion_factor: (frm) => berechne(frm),
			stock_qty: (frm) => berechne(frm),
			discount_percentage: (frm) => berechne(frm),
			discount_amount: (frm) => berechne(frm),
		});
	}

	return { setup, berechne, ek_laden, vk_laden };
})();

muensch.margin.setup("Quotation", "Quotation Item");
muensch.margin.setup("Sales Order", "Sales Order Item");
muensch.margin.setup("Sales Invoice", "Sales Invoice Item");
