app_name = "muensch"
app_title = "Muensch"
app_publisher = "Phillip Münsch, BA"
app_description = "different things"
app_email = "pm@visionworks.eu"
app_license = "mit"


jinja = {"methods": ["muensch.utils.epc_qr_data_uri"]}

doc_events = {
    "Quotation":     {"validate": "muensch.margin.berechne_marge"},
    "Sales Order":   {"validate": "muensch.margin.berechne_marge"},
    "Sales Invoice": {"validate": "muensch.margin.berechne_marge"},
}