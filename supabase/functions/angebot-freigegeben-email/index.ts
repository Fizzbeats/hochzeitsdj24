// =====================================================
// HochzeitsDJ24 — E-Mail an den Kunden, sobald Jens das Angebot freigibt
// Wird per Datenbank-Webhook bei jedem UPDATE in "anfragen" aufgerufen
// (Einrichtung siehe SETUP.md, Abschnitt "E-Mail-Benachrichtigung").
// Feuert nur beim Übergang zu status = 'freigegeben', nicht bei jeder
// weiteren Änderung (z. B. "als bezahlt markieren").
// =====================================================

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
const ABSENDER_EMAIL = Deno.env.get("ABSENDER_EMAIL") ?? "anfragen@hochzeitsdj24.de";
const SEITE_URL = Deno.env.get("SEITE_URL") ?? "https://www.hochzeitsdj24.de";
const ANTWORT_EMAIL = Deno.env.get("BENACHRICHTIGUNG_EMAIL"); // Antworten des Kunden gehen direkt an Jens
// In jeder Supabase Edge Function automatisch vorhanden:
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Nur POST erlaubt", { status: 405 });
  }
  if (!RESEND_API_KEY) {
    console.error("RESEND_API_KEY fehlt als Supabase-Secret.");
    return new Response("Konfiguration unvollständig", { status: 500 });
  }

  let payload: { record?: Record<string, unknown>; old_record?: Record<string, unknown> };
  try {
    payload = await req.json();
  } catch {
    return new Response("Ungültiger Payload", { status: 400 });
  }

  const neu = payload.record;
  const alt = payload.old_record;
  if (!neu) return new Response("Kein Datensatz im Payload", { status: 400 });

  // Nur beim ersten Wechsel auf "freigegeben" eine Mail schicken.
  if (neu.status !== "freigegeben" || alt?.status === "freigegeben") {
    return new Response("Kein relevanter Übergang — keine Mail nötig.", { status: 200 });
  }

  const daten = (neu.daten ?? {}) as Record<string, any>;
  const kunde = daten.kunde ?? {};

  // kunde_mail deckt sowohl angemeldete Kunden als auch anonyme Anfragen ab.
  const empfaenger = (neu.kunde_mail as string | undefined) || kunde.email;
  if (!empfaenger) {
    console.error("Keine E-Mail-Adresse für diese Anfrage gefunden:", neu.id);
    return new Response("Keine Empfänger-Adresse vorhanden", { status: 200 });
  }

  const event = daten.event ?? {};
  const anlass = event.anlass || "Ihre Feier";
  const datum = event.datum
    ? new Date(event.datum + "T12:00:00").toLocaleDateString("de-DE", {
        weekday: "long", day: "2-digit", month: "2-digit", year: "numeric"
      })
    : "";
  const name = kunde.vorname ? `Liebe/r ${escapeHtml(kunde.vorname)}` : "Hallo";

  // Das beim Freigeben hochgeladene Vertrags-PDF holen und anhängen.
  const anhaenge: { filename: string; content: string }[] = [];
  if (neu.pdf_pfad && SUPABASE_URL && SERVICE_KEY) {
    const pdf = await fetch(`${SUPABASE_URL}/storage/v1/object/angebote/${neu.pdf_pfad}`, {
      headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY }
    });
    if (pdf.ok) {
      const bytes = new Uint8Array(await pdf.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const nachname = String(kunde.nachname || "Kunde").replace(/[^\wäöüÄÖÜß-]/g, "");
      anhaenge.push({ filename: `Angebot_HochzeitsDJ24_${nachname}.pdf`, content: btoa(bin) });
    } else {
      console.error("PDF nicht abrufbar:", neu.pdf_pfad, pdf.status);
    }
  }

  const betreff = `Ihr Angebot ist da — ${anlass}${datum ? ' am ' + datum : ''}`;
  const html = `
    <div style="font-family:sans-serif;font-size:15px;color:#222;line-height:1.6">
      <p>${name},</p>
      <p>
        Jens Winter hat Ihr persönliches Angebot für ${escapeHtml(anlass)}${datum ? ' am ' + escapeHtml(datum) : ''}
        geprüft und freigegeben. ${anhaenge.length ? "Sie finden es als PDF im Anhang dieser E-Mail." : `Sie können es in Ihrem <a href="${SEITE_URL}/kundenbereich.html" style="color:#b4901f">Kundenbereich</a> ansehen.`}
      </p>
      <p>
        Passt alles? Dann antworten Sie einfach auf diese E-Mail mit einer kurzen Zusage.
        Passt etwas noch nicht ganz? Schreiben Sie uns ebenfalls per Antwort —
        Jens meldet sich persönlich.
      </p>
      <p>Herzliche Grüße<br>Jens Winter · HochzeitsDJ24</p>
    </div>`;

  const resendResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: `HochzeitsDJ24 <${ABSENDER_EMAIL}>`,
      to: [empfaenger],
      subject: betreff,
      html,
      ...(ANTWORT_EMAIL ? { reply_to: ANTWORT_EMAIL } : {}),
      ...(anhaenge.length ? { attachments: anhaenge } : {})
    })
  });

  if (!resendResponse.ok) {
    const fehler = await resendResponse.text();
    console.error("Resend-Fehler:", fehler);
    return new Response("E-Mail-Versand fehlgeschlagen: " + fehler, { status: 502 });
  }

  return new Response("OK", { status: 200 });
});

/** Nur zur eigenen Absicherung im HTML der E-Mail. */
function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
