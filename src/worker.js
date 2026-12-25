const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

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
    throw new Error("AI trả về định dạng JSON không hợp lệ.");
  }
}

function buildWritingPrompts({ title, taskType, subtype, prompt, essay }) {
  const normalizedTask = String(taskType || "task1").toLowerCase();
  const wordLimitNote =
    normalizedTask === "task1"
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
    `Task: ${normalizedTask.toUpperCase()} (${subtype || "General"})`,
    title ? `Tiêu đề: ${title}` : "",
    `Đề bài:\n${prompt || ""}`,
    `Bài làm của học sinh:\n${essay}`
  ]
    .filter(Boolean)
    .join("\n\n");

  return { systemInstruction, userPrompt };
}

async function callGroqChat(env, { systemInstruction, userPrompt, temperature = 0.3 }) {
  const apiKey = env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("Thiếu GROQ_API_KEY trong Runtime variables and secrets.");
  }

  const model = env.GROQ_MODEL || DEFAULT_CHAT_MODEL;

  const res = await fetch("[https://api.groq.com/openai/v1/chat/completions](https://api.groq.com/openai/v1/chat/completions)", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      temperature,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: userPrompt }
      ]
    })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `Groq API lỗi (HTTP ${res.status}).`);
  }

  return data?.choices?.[0]?.message?.content || "";
}

async function gradeWritingWithGroq(env, payload) {
  const { systemInstruction, userPrompt } = buildWritingPrompts(payload);
  const rawText = await callGroqChat(env, {
    systemInstruction,
    userPrompt,
    temperature: 0.3
  });
  const parsed = parseJsonLoose(rawText);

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

async function transcribeWithGroq(env, audioFile) {
  const apiKey = env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("Thiếu GROQ_API_KEY trong Runtime variables and secrets.");
  }

  const form = new FormData();
  const filename =
    typeof audioFile?.name === "string" && audioFile.name
      ? audioFile.name
      : "speaking.webm";
  form.append("file", audioFile, filename);
  form.append("model", env.GROQ_WHISPER_MODEL || DEFAULT_WHISPER_MODEL);
  form.append("language", "en");

  const res = await fetch("[https://api.groq.com/openai/v1/audio/transcriptions](https://api.groq.com/openai/v1/audio/transcriptions)", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`
    },
    body: form
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      data?.error?.message || `Groq Whisper lỗi (HTTP ${res.status}).`
    );
  }

  return String(data?.text || "").trim();
}

async function gradeSpeakingWithGroq(env, { part, title, prompt, hints, requirements, transcript }) {
  const normalizedPart = String(part || "part1").toLowerCase();

  const systemInstruction = [
    "Bạn là giám khảo IELTS Speaking chuyên nghiệp, chấm bám sát IELTS Speaking Band Descriptors (public version) trên thang 0.0 - 9.0 (bước 0.5).",
    "Lưu ý quan trọng: Bạn chấm dựa trên transcript nên điểm PR (Pronunciation) chỉ mang tính tham khảo sơ bộ; hãy nhắc giáo viên nghe trực tiếp file ghi âm để chốt PR.",
    "Trả về DUY NHẤT một JSON hợp lệ (không markdown, không giải thích ngoài JSON) theo cấu trúc:",
    '{"fc":number,"lr":number,"gra":number,"pr":number,"overall":number,"feedback":string,"upgraded_sample":string}',
    "Quy tắc feedback: tiếng Việt ngắn gọn, nêu điểm mạnh, lỗi cần sửa và lưu ý về ngữ điệu/phát âm cần GV nghe lại.",
    "Quy tắc upgraded_sample: viết lại câu trả lời mẫu tự nhiên, mạch lạc, đúng trọng tâm Part đang thi."
  ].join("\n");

  const userPrompt = [
    `Part: ${normalizedPart.toUpperCase()}`,
    title ? `Tiêu đề: ${title}` : "",
    prompt ? `Đề bài:\n${prompt}` : "",
    hints ? `Gợi ý của GV:\n${hints}` : "",
    requirements ? `Yêu cầu:\n${requirements}` : "",
    `Transcript bài nói của học sinh:\n${transcript}`
  ]
    .filter(Boolean)
    .join("\n\n");

  const rawText = await callGroqChat(env, {
    systemInstruction,
    userPrompt,
    temperature: 0.3
  });
  const parsed = parseJsonLoose(rawText);

  const fc = roundBand(parsed.fc);
  const lr = roundBand(parsed.lr);
  const gra = roundBand(parsed.gra);
  const pr = roundBand(parsed.pr);
  const bands = [fc, lr, gra, pr].filter((v) => typeof v === "number");
  const overall =
    bands.length === 4
      ? roundBand(bands.reduce((a, b) => a + b, 0) / 4)
      : roundBand(parsed.overall);

  return {
    transcript,
    fc,
    lr,
    gra,
    pr,
    overall,
    feedback: parsed.feedback || "",
    upgraded_sample: parsed.upgraded_sample || ""
  };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: JSON_HEADERS });
    }

    const url = new URL(request.url);

    if (url.pathname === "/api/grade-writing") {
      if (request.method !== "POST") {
        return jsonResponse({ error: "Method not allowed" }, 405);
      }

      try {
        const body = await request.json();
        const essay = String(body?.essay || "");
        if (!essay.trim()) {
          return jsonResponse({ error: "Bài viết trống, không thể chấm." }, 400);
        }

        const result = await gradeWritingWithGroq(env, { ...body, essay });
        return jsonResponse(result, 200);
      } catch (err) {
        return jsonResponse(
          { error: err?.message || "Lỗi máy chủ khi chấm Writing AI." },
          500
        );
      }
    }

    if (url.pathname === "/api/grade-speaking") {
      if (request.method !== "POST") {
        return jsonResponse({ error: "Method not allowed" }, 405);
      }

      try {
        const formData = await request.formData();
        const audioFile = formData.get("audio");
        if (!audioFile || typeof audioFile === "string") {
          return jsonResponse({ error: "Thiếu file ghi âm Speaking." }, 400);
        }

        const transcript = await transcribeWithGroq(env, audioFile);
        if (!transcript) {
          return jsonResponse(
            { error: "Không nhận diện được giọng nói trong file ghi âm." },
            400
          );
        }

        const result = await gradeSpeakingWithGroq(env, {
          part: String(formData.get("part") || "part1"),
          title: String(formData.get("title") || ""),
          prompt: String(formData.get("prompt") || ""),
          hints: String(formData.get("hints") || ""),
          requirements: String(formData.get("requirements") || ""),
          transcript
        });

        return jsonResponse(result, 200);
      } catch (err) {
        return jsonResponse(
          { error: err?.message || "Lỗi máy chủ khi chấm Speaking AI." },
          500
        );
      }
    }

    return env.ASSETS.fetch(request);
  }
};
