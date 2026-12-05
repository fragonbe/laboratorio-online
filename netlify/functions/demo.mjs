// Sirve una demo cifrada solo mientras no haya caducado (reloj del servidor).
// El repositorio solo contiene archivos .enc: sin el enlace con el token no se pueden descifrar.
import { readdirSync, readFileSync } from "node:fs";
import { scryptSync, createDecipheriv } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";

const DIR = join(process.cwd(), "demos");
const page = (t, m, s) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t}</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1220;color:#e8eefc;font-family:system-ui,sans-serif;text-align:center;padding:24px"><div style="max-width:420px"><div style="font-size:42px">🧪</div><h1 style="font-size:22px;margin:12px 0 8px">${t}</h1><p style="color:#9fb0d0;line-height:1.5">${m}</p></div></body>`,
  { status: s, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

function open(buf, token) {
  if (buf.subarray(0, 4).toString() !== "LDM1") return null;
  const salt = buf.subarray(4, 20), iv = buf.subarray(20, 32), tag = buf.subarray(32, 48), data = buf.subarray(48);
  try {
    const d = createDecipheriv("aes-256-gcm", scryptSync(token, salt, 32), iv); d.setAuthTag(tag);
    return JSON.parse(gunzipSync(Buffer.concat([d.update(data), d.final()])).toString());
  } catch { return null; }
}

export default async (req) => {
  const token = decodeURIComponent(new URL(req.url).pathname.split("/").filter(Boolean).pop() || "");
  if (token.length < 16 || token.length > 64) return page("Enlace no válido", "Este enlace de demo no existe.", 404);
  let files = []; try { files = readdirSync(DIR).filter(f => f.endsWith(".enc")); } catch {}
  for (const f of files) {
    const p = open(readFileSync(join(DIR, f)), token);
    if (!p) continue;
    if (Date.now() > p.exp) return page("La demo ha caducado", "Esta versión de prueba ya no está disponible. Contacta con quien te facilitó el enlace.", 410);
    return new Response(p.html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
  }
  return page("Enlace no válido", "Este enlace de demo no existe o ha cambiado.", 404);
};

export const config = { path: "/demo/*" };
