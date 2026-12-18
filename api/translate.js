// Server-side IRIS 5 translation. The Sign-Speak key lives only in the
// SIGN_SPEAK_API_KEY environment variable on the server — never in the browser.
export const config = { api: { bodyParser: false } };

const API = "https://api.sign-speak.com/v1";

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const key = process.env.SIGN_SPEAK_API_KEY;
  if (!key) return res.status(503).json({ error: "server key not configured" });
  const auth = { Authorization: `Bearer ${key}` };

  try {
    const video = await readBody(req);
    // Vercel serverless request bodies cap near 4.5 MB (measured live:
    // a 4.49 MB sample returned FUNCTION_PAYLOAD_TOO_LARGE).
    if (!video.length || video.length > 4 * 1024 * 1024) {
      return res.status(400).json({ error: "video must be 1 byte to 4 MB on this deployment" });
    }
    // 1. Upload (purpose part must precede file part)
    const form = new FormData();
    form.append("purpose", "input");
    form.append("file", new Blob([video], { type: req.headers["content-type"] || "video/mp4" }), "signed.mp4");
    const up = await fetch(`${API}/files`, { method: "POST", headers: auth, body: form });
    if (!up.ok) throw new Error(`upload ${up.status}`);
    const file = await up.json();

    // 2. Wait until the file is ready
    for (let i = 0; i < 30; i++) {
      const r = await fetch(`${API}/files/${file.id}`, { headers: auth });
      const f = await r.json();
      if (f.status === "ready") break;
      if (f.status === "failed") throw new Error("file processing failed");
      await new Promise((s) => setTimeout(s, 1000));
    }

    // 3. Translate with IRIS 5 and poll the background job
    const created = Date.now();
    const tr = await fetch(`${API}/sign/translations`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "iris.5.view", input: { file_id: file.id }, response_format: "json" }),
    });
    if (!tr.ok) throw new Error(`translation ${tr.status}`);
    let job = await tr.json();
    for (let i = 0; i < 60 && job.status !== "completed"; i++) {
      if (job.status === "failed") throw new Error("translation failed");
      await new Promise((s) => setTimeout(s, 2000));
      const r = await fetch(`${API}/sign/translations/${job.id}`, { headers: auth });
      job = await r.json();
    }
    if (job.status !== "completed") throw new Error("translation timed out");

    // Measured live 18 Dec 2026: text/confidence/segments sit at the top
    // level of the job, not under job.output.
    const out = job.output || job;
    const segments = Array.isArray(out.segments) ? out.segments : [];
    return res.status(200).json({
      transcript: out.text || out.transcript || segments.map((s) => s.text).join(" "),
      // Missing confidence stays null: the gate is fail-closed on it.
      confidence: typeof out.confidence === "number" ? out.confidence : null,
      segments,
      usageSeconds: job.usage?.input_seconds ?? null,
      jobId: job.id || null,
      model: "iris.5.view",
      serverSeconds: Math.round((Date.now() - created) / 1000),
    });
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }
}
