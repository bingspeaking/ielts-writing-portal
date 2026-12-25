export async function onRequestPost(context) {
  const corsHeaders = {
    "Content-Type": "application/json; charset=utf-8"
  };

  try {
    const apiKey = context.env.GEMINI_API_KEY;
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: "Thiếu GEMINI_API_KEY trong Environment Variables của Cloudflare." }),
        { status: 500, headers: corsHeaders }
      );
    }

    const body = await context.request.json();
    const {
      title = "",
      taskType = "task1",
      subtype = "",
      prompt = "",
      essay = ""
    } = body || {};

    if (!essay.trim()) {
      return new Response(
        JSON.stringify({ error: "Bài viết trống, không thể chấm." }),
        { status: 400, headers: corsHeaders }
      );
    }

    const wordLimitNote = taskType === "task1"
      ? "Task 1: tối ưu gọn dưới 200 từ."
      : "Task 2: tối ưu gọn dưới 300 từ.";

    const systemInstruction = `
Bạn là giám khảo IELTS Writing chuyên nghiệp, chấm bám sát IELTS Writing Band Descriptors (public version) trên thang 0.0 - 9.0 (bước 0.5).
Yêu cầu:
1. Chấm công bằng, sát thực tế (đặc biệt với Task 1 diagram/process ít số liệu).
2. Trả về DUY NHẤT một JSON hợp lệ (không markdown fence, không giải thích ngoài JSON) theo schema:
{
  "tr": number,
  "cc": number,
  "lr": number,
  "gra": number,
  "overall": number,
  "feedback": string,
  "upgraded_essay": string,
  "sample_essay": string,
  "errors": [
    {
      "type": "spelling" | "grammar" | "collocation",
      "original": string,
      "suggestion": string,
      "note": string
    }
  ]
}
3. Quy tắc cho upgraded_essay: sửa lỗi ngữ pháp/chính tả/collocation, nâng cấp từ vựng B2/C1 và cấu trúc câu (đảo ngữ, câu điều kiện, mệnh đề quan hệ/phân từ), ${wordLimitNote}
4. Quy tắc cho feedback: ngắn gọn, rõ điểm mạnh/điểm cần sửa bằng tiếng Việt để giáo viên đọc lại và chỉnh sửa trước khi publish.
`.trim();

    const userPrompt = [
      `Task: ${taskType.toUpperCase()} (${subtype || "General"})`,
      title ? `Tiêu đề: ${title}` : "",
      `Đề bài:\n${prompt}`,
      `Bài làm của học sinh:\n${essay}`
    ].filter(Boolean).join("\n\n");

    const model = context.env.GEMINI_MODEL || "gemini-2.5-flash";
    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const geminiRes = await fetch(geminiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemInstruction }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.3,
          responseMimeType: "application/json"
        }
      })
    });

    const geminiData = await geminiRes.json();
    if (!geminiRes.ok) {
      return new Response(
        JSON.stringify({ error: geminiData?.error?.message || "Gemini API trả về lỗi." }),
        { status: 502, headers: corsHeaders }
      );
    }

    const rawText = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const cleaned = rawText.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim();

    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      return new Response(
        JSON.stringify({ error: "AI trả về dữ liệu không phải JSON hợp lệ.", raw: rawText }),
        { status: 502, headers: corsHeaders }
      );
    }

    const roundBand = (v) => {
      const n = Number(v);
      if (Number.isNaN(n)) return null;
      return Math.max(0, Math.min(9, Math.round(n * 2) / 2));
    };

    const tr = roundBand(parsed.tr);
    const cc = roundBand(parsed.cc);
    const lr = roundBand(parsed.lr);
    const gra = roundBand(parsed.gra);
    const parts = [tr, cc, lr, gra].filter((x) => typeof x === "number");
    const overall = parts.length === 4 ? roundBand(parts.reduce((a, b) => a + b, 0) / 4) : roundBand(parsed.overall);

    return new Response(
      JSON.stringify({
        tr,
        cc,
        lr,
        gra,
        overall,
        feedback: parsed.feedback || "",
        upgraded_essay: parsed.upgraded_essay || "",
        sample_essay: parsed.sample_essay || "",
        errors: Array.isArray(parsed.errors) ? parsed.errors : []
      }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err?.message || "Lỗi máy chủ khi chấm AI." }),
      { status: 500, headers: corsHeaders }
    );
  }
}
