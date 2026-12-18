// Server-side ASL avatar generation (staff reply). Key stays on the server.
const API = "https://api.sign-speak.com/v1";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const key = process.env.SIGN_SPEAK_API_KEY;
  if (!key) return res.status(503).json({ error: "server key not configured" });
  const text = String(req.body?.text || "").slice(0, 500).trim();
  if (!text) return res.status(400).json({ error: "text required" });
  const auth = { Authorization: `Bearer ${key}` };

  try {
    const gen = await fetch(`${API}/sign/generations`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "slg.3.md", input: { text }, avatar: "default-female" }),
    });
    if (!gen.ok) throw new Error(`generation ${gen.status}`);
    let job = await gen.json();
    for (let i = 0; i < 60 && job.status !== "completed"; i++) {
      if (job.status === "failed") throw new Error("generation failed");
      await new Promise((s) => setTimeout(s, 2000));
      const r = await fetch(`${API}/sign/generations/${job.id}`, { headers: auth });
      job = await r.json();
    }
    if (job.status !== "completed") throw new Error("generation timed out");
    const url = job.output?.url || job.output?.video_url;
    if (!url) throw new Error("no video in output");
    return res.status(200).json({ videoUrl: url });
  } catch (err) {
    return res.status(502).json({ error: String(err.message || err) });
  }
}
