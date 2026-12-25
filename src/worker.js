export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/grade-writing") {
      if (request.method !== "POST") {
        return new Response(JSON.stringify({ error: "Method not allowed" }), {
          status: 405,
          headers: { "Content-Type": "application/json; charset=utf-8" }
        });
      }

      try {
        const apiKey = env.GEMINI_API_KEY;
        if (!apiKey) {
          return new Response(
            JSON.stringify({ error: "Thiếu GEMINI_API_KEY trong Variables and secrets." }),
            { status: 500, headers: { "Content-Type": "application/json; charset=utf-8" } }
          );
        }

        const { title = "", taskType = "task1", subtype = "", prompt = "", essay = "" } = await request.json();
        if (!essay.trim()) {
          return new Response(
            JSON.stringify({ error: "Bài viết trống, không thể chấm." }),
            { status: 400, headers: { "Content-Type": "application/json; charset=utf-8" } }
          );
        }

        const wordLimitNote = taskType === "task1"
          ? "Task 1: tối ưu gọn dưới 200 từ."
          : "Task 2: tối ưu gọn dưới 300 từ.";

        const systemInstruction = `
