const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

const GROQ_WHISPER_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";

const DEFAULT_CHAT_MODEL = "openai/gpt-oss-120b";
const DEFAULT_WHISPER_MODEL = "whisper-large-v3-turbo";

function roundBand(value) {
  const num = Number(value);
  if (Number.isNaN(num)) return null;
  return Math.max(0, Math.min(9, Math.round(num * 2) / 2));
}

function parseJsonLoose(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return {};
  const cleaned = text
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error("AI trả về JSON không hợp lệ.");
  }
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: JSON_HEADERS });
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const apiKey = env.GROQ_API_KEY;
    if (!apiKey) {
      return new Response(JSON.stringify({ error: "Thiếu GROQ_API_KEY." }), {
        status: 500,
        headers: JSON_HEADERS
      });
    }

    const formData = await request.formData();
    const audioFile = formData.get("audio");
    if (!audioFile || typeof audioFile === "string") {
      return new Response(JSON.stringify({ error: "Thiếu file ghi âm Speaking." }), {
        status: 400,
        headers: JSON_HEADERS
      });
    }

    // 1. Whisper gỡ băng
    const whisperForm = new FormData();
    const fileName =
      typeof audioFile.name === "string" && audioFile.name.trim()
        ? audioFile.name.trim()
        : "speaking.webm";
    whisperForm.append("file", audioFile, fileName);
    whisperForm.append("model", env.GROQ_WHISPER_MODEL || DEFAULT_WHISPER_MODEL);
    whisperForm.append("language", "en");

    const sttRes = await fetch(GROQ_WHISPER_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: whisperForm
    });
    const sttData = await sttRes.json().catch(() => ({}));
    if (!sttRes.ok) {
      throw new Error(sttData?.error?.message || `Groq Whisper lỗi (${sttRes.status}).`);
    }

    const transcript = String(sttData?.text || "").trim();
    if (!transcript) {
      return new Response(JSON.stringify({ error: "Không nhận diện được giọng nói." }), {
        status: 400,
        headers: JSON_HEADERS
      });
    }

    // 2. Chấm IELTS Speaking 4 tiêu chí
    const part = String(formData.get("part") || "part1").toUpperCase();
    const title = String(formData.get("title") || "");
    const prompt = String(formData.get("prompt") || "");
    const hints = String(formData.get("hints") || "");
    const requirements = String(formData.get("requirements") || "");

    const systemInstruction = [
      "Bạn là giám khảo IELTS Speaking chuyên nghiệp, chấm thang 0.0 - 9.0 (bước 0.5).",
      "Lưu ý: Chấm dựa trên transcript nên PR chỉ mang tính tham khảo; nhắc GV nghe trực tiếp audio để chốt PR.",
      "Trả về DUY NHẤT JSON hợp lệ:",
      '{"fc":number,"lr":number,"gra":number,"pr":number,"overall":number,"feedback":string,"upgraded_sample":string}'
    ].join("\n");

    const userPrompt = [
      `Part: ${part}`,
      title ? `Tiêu đề: ${title}` : "",
      prompt ? `Đề bài:\n${prompt}` : "",
      hints ? `Gợi ý:\n${hints}` : "",
      requirements ? `Yêu cầu:\n${requirements}` : "",
      `Transcript:\n${transcript}`
    ]
      .filter(Boolean)
      .join("\n\n");

    const chatRes = await fetch(GROQ_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: env.GROQ_MODEL || DEFAULT_CHAT_MODEL,
        temperature: 0.3,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemInstruction },
          { role: "user", content: userPrompt }
        ]
      })
    });

    const chatData = await chatRes.json().catch(() => ({}));
    if (!chatRes.ok) {
      throw new Error(chatData?.error?.message || `Groq Chat lỗi (${chatRes.status}).`);
    }

    const parsed = parseJsonLoose(chatData?.choices?.[0]?.message?.content || "{}");
    const fc = roundBand(parsed.fc);
    const lr = roundBand(parsed.lr);
    const gra = roundBand(parsed.gra);
    const pr = roundBand(parsed.pr);
    const bands = [fc, lr, gra, pr].filter((v) => typeof v === "number");
    const overall =
      bands.length === 4
        ? roundBand(bands.reduce((a, b) => a + b, 0) / 4)
        : roundBand(parsed.overall);

    return new Response(
      JSON.stringify({
        transcript,
        fc,
        lr,
        gra,
        pr,
        overall,
        feedback: parsed.feedback || "",
        upgraded_sample: parsed.upgraded_sample || ""
      }),
      { status: 200, headers: JSON_HEADERS }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err?.message || "Lỗi chấm Speaking AI." }),
      { status: 500, headers: JSON_HEADERS }
    );
  }
}
