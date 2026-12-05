// Calcula qué debería ocurrir cuando el simulador no tiene programada una reacción.
// Sin clave propia del sitio: cada centro aporta la suya (cabecera X-AI-Key) y paga su uso. La clave no se guarda ni se registra.
import { createHmac, timingSafeEqual } from "node:crypto";

const MODEL = process.env.AI_MODEL || "gemini-3.5-flash-lite";
const MAX_BODY = 12000;
const WINDOW_MS = 10 * 60 * 1000, PER_WINDOW = Number(process.env.AI_RATE_10MIN || 20);
const hits = new Map(); // limitador por instancia: mejor esfuerzo, no sustituye a un límite global

const TIPOS = "burbujas, efervescencia, espuma, ebullicion, humo, vapor, chispas, llama, brillo, calor, hielo, precipitado, cristales, color, capas, destello";
const SYSTEM = `Eres el motor de predicción de un simulador educativo de química (2º ESO a 2º Bachillerato). Recibes el estado de un recipiente (sustancias con sus moles, temperatura, pH, si está cerrado, si se calienta) y las sustancias que acaban de mezclarse sin que el simulador tenga una reacción programada.
Decide qué ocurriría de verdad en un laboratorio. Si no ocurre nada apreciable, devuelve confianza baja, conversion 0 y efectos vacío. No inventes reacciones: si dudas, confianza < 0,5.
Responde SOLO un objeto JSON con estos campos:
- ecuacion: ecuación ajustada en texto.
- explicacion: 1-2 frases en español claras para un alumno.
- confianza: 0-1.
- conversion: fracción 0-1 del reactivo limitante que reacciona en pocos segundos.
- reactivos: {id_sustancia: coeficiente} usando SOLO ids de la lista "ids" recibida.
- productos: {id_sustancia: coeficiente} solo con ids que existan en "mm" (masas molares dadas); la masa de reactivos y productos debe cuadrar.
- productos_visuales: [{nombre, color:"#rrggbb", estado:"s"|"l"|"g"}] para productos que no tengan id (precipitados, soluciones coloreadas, gases).
- delta_T: variación de temperatura en °C (negativa si endotérmica), entre -40 y 60.
- gas_mol_por_mol: moles de gas por mol de reacción (0 si no hay).
- necesita_agitar: true si las sustancias son inmiscibles o sólidas y solo reaccionan al mezclarlas.
- necesita_calor: true si exige calentar.
- peligro: "ninguno" | "tapon" (sube la presión en recipiente cerrado) | "explosion" (solo si realmente es explosiva; confianza ≥ 0,85).
- efectos: lista de hasta 6 {tipo, intensidad 0-1, duracion segundos 1-25, color opcional "#rrggbb"}; tipo ∈ {${TIPOS}}. Elige solo los que se verían de verdad.
Si recibes "pista_real", es una reacción que sí ocurre en la realidad: calcúlala. Usa química real y datos reales; no exageres.`;

function b64u(s) { return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"); }
function verifyJwt(tok, secret) {
  const [h, p, sig] = String(tok || "").split(".");
  if (!h || !p || !sig) return false;
  const ex = createHmac("sha256", secret).update(h + "." + p).digest();
  const got = b64u(sig);
  if (ex.length !== got.length || !timingSafeEqual(ex, got)) return false;
  try { const c = JSON.parse(b64u(p).toString()); return !c.exp || c.exp * 1000 > Date.now(); } catch { return false; }
}
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export default async (req, context) => {
  if (req.method !== "POST") return json({ error: "metodo" }, 405);
  const key = (req.headers.get("x-ai-key") || "").trim();
  if (!/^[\w.-]{20,200}$/.test(key)) return json({ error: "sin_clave" }, 401);

  // Si hay SESSION_SECRET se exige un token de sesión firmado (HS256). Sin él, solo límite por IP.
  const secret = process.env.SESSION_SECRET;
  if (secret) {
    const tok = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!verifyJwt(tok, secret)) return json({ error: "no_autorizado" }, 401);
  }
  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "x";
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < WINDOW_MS);
  if (arr.length >= PER_WINDOW) return json({ error: "limite" }, 429);
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json({ error: "payload_grande" }, 413);
  let b; try { b = JSON.parse(raw); } catch { return json({ error: "json" }, 400); }
  const ids = Array.isArray(b.ids) ? b.ids.filter(x => typeof x === "string").slice(0, 20) : [];
  if (ids.length < 2) return json({ error: "sin_datos" }, 400);
  const user = JSON.stringify({ ids, mm: b.mm || {}, T: Number(b.T) || 22, cerrado: !!b.closed, calentando: !!b.heat, estado: String(b.ctx || "").slice(0, 3000), pista_real: String(b.pista || "").slice(0, 300) });

  try {
    let r;
    for (let i = 0; i < 3; i++) {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 1200, responseMimeType: "application/json" },
      }),
      signal: AbortSignal.timeout(20000),
    });
      if (r.status !== 503 && r.status !== 429) break;
      await new Promise(res => setTimeout(res, 1200 * (i + 1)));
    }
    if (!r.ok) {
      let d = ""; try { d = (await r.text()).slice(0, 300).split(key).join("***").replace(/AIza[\w-]+|AQ\.[\w.-]+/g, "***"); } catch {}
      console.error("proveedor IA", r.status, d);
      return json({ error: "ia_no_disponible", proveedor: r.status, detalle: d }, 502);
    }
    const j = await r.json();
    const txt = j?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
    let fx; try { fx = JSON.parse(txt); } catch { return json({ error: "respuesta_invalida" }, 502); }
    return json({ fx });
  } catch { return json({ error: "ia_no_disponible" }, 502); }
};

export const config = { path: "/api/ai-effects" };
