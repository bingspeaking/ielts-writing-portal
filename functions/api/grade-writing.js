export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const { title, taskType, subtype, prompt, essay } = await request.json();

    if (!essay || !essay.trim()) {
      return new Response(JSON.stringify({ error: "Bài viết trống." }), { status: 400 });
    }

    const systemPrompt = `Bạn là giám khảo IELTS Writing (Band 9.0). Chấm bài nháp cho giáo viên sửa lại.
Trả về ĐÚNG JSON (không markdown):
{
  "tr": number,
  "cc": number,
  "lr": number,
  "gra": number,
  "overall": number,
  "errors": [
    { "type": "spelling|grammar|collocation", "original": "...", "suggestion": "...", "note": "..." }
  ],
  "feedback": "nhận xét ngắn gọn tiếng Việt",
  "upgraded_essay": "bài viết nâng cấp hoàn chỉnh",
  "sample_essay": "bài mẫu Band 8.0+ tham khảo"
}`;

    const userPrompt = `Task: ${taskType || "task1"} (${subtype || "General"})
Title: ${title || ""}
Prompt: ${prompt || ""}
Student essay:
${essay}`;

    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${env.GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.3 }
        })
      }
    );

    const data = await resp.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const parsed = JSON.parse(rawText);

    return new Response(JSON.stringify(parsed), {
      headers: { "Content-Type": "application/json" }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message || "AI grading error" }), { status: 500 });
  }
}
