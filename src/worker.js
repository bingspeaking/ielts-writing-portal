const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8" };

function roundBand(value) {
  const num = Number(value);
  if (Number.isNaN(num)) return null;
  return Math.max(0, Math.min(9, Math.round(num * 2) / 2));
}

function buildPrompts({ title, taskType, subtype, prompt, essay }) {
  const wordLimitNote =
    taskType === "task1"
      ? "Task 1: tối ưu gọn 180-200 từ."
      : "Task 2: tối ưu gọn 270-300 từ.";

  const systemInstruction = [
    "Bạn là giám khảo IELTS Writing chuyên nghiệp, chấm bám sát IELTS Writing Band Descriptors (public version) trên thang 0.0 - 9.0 (bước 0.5).",
    "Trả về DUY NHẤT một JSON hợp lệ (không markdown, không giải thích ngoài JSON) theo cấu trúc:",
    '{"tr":number,"cc":number,"lr":number,"gra":number,"overall":number,"feedback":string,"upgraded_essay":string,"sample_essay":string,"errors":[{"type":"spelling"|"grammar"|"collocation","original":string,"suggestion":string,"note":string}]}',
    `Quy tắc upgraded_essay: sửa lỗi ngữ pháp/chính tả/collocation, nâng cấp từ vựng B2/C1 và cấu trúc câu, ${wordLimitNote}`,
    "Quy tắc feedback: tiếng Việt ngắn gọn, rõ điểm mạnh và điểm cần sửa để giáo viên chỉnh lại trước khi publish."
  ].join("\n");

  const userPrompt = [
    `Task: ${(taskType || "task1").toUpperCase()} (${subtype || "General"})`,
    title ? `Tiêu đề: ${title}` : "",
    `Đề bài:\n${prompt}`,
    `Bài làm của học sinh:\n${essay}`
  ]
    .filter(Boolean)
    .join("\n\n");

  return { systemInstruction, userPrompt };
}

async function gradeWithGroq(env, payload) {
  const apiKey = env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("Thiếu GROQ_API_KEY trong Runtime variables and secrets.");
  }

  const model = env.GROQ_MODEL || "llama-3.3-70b-versatile";
  const { systemInstruction, userPrompt } = buildPrompts(payload);

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: userPrompt }
      ]
    })
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || "Groq API trả về lỗi.");
  }

  const rawText = data?.choices?.[0]?.message?.content || "";
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned);

  const tr = roundBand(parsed.tr);
  const cc = roundBand(parsed.cc);
  const lr = roundBand(parsed.lr);
  const gra = roundBand(parsed.gra);
  const bands = [tr, cc, lr, gra].filter((v) => typeof v === "number");
  const overall =
    bands.length === 4
      ? roundBand(bands.reduce((a, b) => a + b, 0) / 4)
      : roundBand(parsed.overall);

  return {
    tr,
    cc,
    lr,
    gra,
    overall,
    feedback: parsed.feedback || "",
    upgraded_essay: parsed.upgraded_essay || "",
    sample_essay: parsed.sample_essay || "",
    errors: Array.isArray(parsed.errors) ? parsed.errors : []
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/grade-writing") {
      if (request.method !== "POST") {
        return new Response(JSON.stringify({ error: "Method not allowed" }), {
          status: 405,
          headers: JSON_HEADERS
        });
      }

      try {
        const body = await request.json();
        const essay = String(body?.essay || "");
        if (!essay.trim()) {
          return new Response(
            JSON.stringify({ error: "Bài viết trống, không thể chấm." }),
            { status: 400, headers: JSON_HEADERS }
          );
        }

        const result = await gradeWithGroq(env, { ...body, essay });
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: JSON_HEADERS
        });
      } catch (err) {
        return new Response(
          JSON.stringify({ error: err?.message || "Lỗi máy chủ khi chấm AI." }),
          { status: 500, headers: JSON_HEADERS }
        );
      }
    }

    return env.ASSETS.fetch(request);
  }
};
