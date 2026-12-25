(() => {
  const BUCKET = "speaking-audio";

  function getSupabase() {
    if (window.sb && typeof window.sb.from === "function") return window.sb;
    if (window.supabaseClient && typeof window.supabaseClient.from === "function") return window.supabaseClient;
    if (window.supabase && typeof window.supabase.createClient === "function" && window.SUPABASE_CONFIG?.url && window.SUPABASE_CONFIG?.anonKey) {
      window.sb = window.supabase.createClient(window.SUPABASE_CONFIG.url, window.SUPABASE_CONFIG.anonKey);
      return window.sb;
    }
    return null;
  }
  function calcOverall(fc, lr, gra, pr) {
    const vals = [fc, lr, gra, pr].map(Number).filter((n) => !Number.isNaN(n));
    if (vals.length !== 4) return "";
    return (Math.round(((vals.reduce((a, b) => a + b, 0) / 4) * 2)) / 2).toFixed(1);
  }

  // Bộ ghi âm tái sử dụng cho cả Học sinh và Giáo viên
  function createRecorder({ onStop }) {
    let mediaRecorder = null;
    let chunks = [];
    let stream = null;
    let startedAt = 0;

    return {
      async start() {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        chunks = [];
        startedAt = Date.now();
        const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : "";
        mediaRecorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);

        mediaRecorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) chunks.push(e.data);
        };
        mediaRecorder.onstop = () => {
          const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
          const blob = new Blob(chunks, { type: mediaRecorder.mimeType || "audio/webm" });
          stream.getTracks().forEach((t) => t.stop());
          onStop?.({ blob, durationSec });
        };
        mediaRecorder.start();
      },
      stop() {
        if (mediaRecorder && mediaRecorder.state !== "inactive") {
          mediaRecorder.stop();
        }
      }
    };
  }

  async function uploadAudio(path, blob) {
    const sb = getSupabase();
    const { error } = await sb.storage.from(BUCKET).upload(path, blob, {
      contentType: blob.type || "audio/webm",
      upsert: true
    });
    if (error) throw error;
    return path;
  }

  async function getAudioUrl(path) {
    if (!path) return "";
    const sb = getSupabase();
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
    if (!error && data?.signedUrl) return data.signedUrl;
    const pub = sb.storage.from(BUCKET).getPublicUrl(path);
    return pub?.data?.publicUrl || "";
  }

  async function callSpeakingAI({ blob, assignment }) {
    const fd = new FormData();
    fd.append("audio", blob, "speaking.webm");
    fd.append("part", assignment.part || "part1");
    fd.append("title", assignment.title || "");
    fd.append("prompt", assignment.prompt || "");
    fd.append("hints", assignment.hints || "");
    fd.append("requirements", assignment.requirements || "");

    const res = await fetch("/api/grade-speaking", { method: "POST", body: fd });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Lỗi chấm AI Speaking");
    return json;
  }

  window.SpeakingPortal = {
    async renderStudentView(container, user) {
      const sb = getSupabase();
if (!sb) {
  container.innerHTML = "<p>Chưa khởi tạo được Supabase client (kiểm tra config.js).</p>";
  return;
}
      container.innerHTML = `
        <div class="spk-wrap">
          <h3>IELTS Speaking — Đề được giao (Part 1 / Part 2 / Part 3)</h3>
          <div id="spk-assignments">Đang tải đề...</div>
          <hr/>
          <h3>Bài nói đã nộp & Kết quả</h3>
          <div id="spk-my-subs">Đang tải...</div>
        </div>
      `;

      const { data: assignments } = await sb
        .from("speaking_assignments")
        .select("*")
        .order("created_at", { ascending: false });

      const listEl = container.querySelector("#spk-assignments");
      listEl.innerHTML = (assignments || [])
        .map(
          (a) => `
          <div class="spk-card" data-id="${a.id}" style="border:1px solid #ddd;padding:12px;margin:8px 0;border-radius:8px;">
            <strong>[${a.part.toUpperCase()}] ${a.title}</strong>
            <p>${a.prompt}</p>
            ${a.hints ? `<p><em>Gợi ý:</em> ${a.hints}</p>` : ""}
            ${a.requirements ? `<p><em>Yêu cầu:</em> ${a.requirements}</p>` : ""}
            <button class="spk-rec-start" data-id="${a.id}">Bắt đầu ghi âm</button>
            <button class="spk-rec-stop" data-id="${a.id}" disabled>Dừng</button>
            <span class="spk-status" data-id="${a.id}"></span>
            <div class="spk-preview" data-id="${a.id}"></div>
            <button class="spk-submit" data-id="${a.id}" style="display:none;margin-top:8px;">Gửi bài</button>
          </div>`
        )
        .join("") || "<p>Chưa có đề Speaking nào.</p>";

      const drafts = {};
      listEl.querySelectorAll(".spk-card").forEach((card) => {
        const id = card.dataset.id;
        const assignment = (assignments || []).find((x) => x.id === id);
        const startBtn = card.querySelector(".spk-rec-start");
        const stopBtn = card.querySelector(".spk-rec-stop");
        const submitBtn = card.querySelector(".spk-submit");
        const statusEl = card.querySelector(".spk-status");
        const previewEl = card.querySelector(".spk-preview");

        const recorder = createRecorder({
          onStop({ blob, durationSec }) {
            drafts[id] = { blob, durationSec };
            const url = URL.createObjectURL(blob);
            previewEl.innerHTML = `<audio controls src="${url}" style="margin-top:8px;width:100%;"></audio>`;
            submitBtn.style.display = "inline-block";
            statusEl.textContent = `Đã ghi ${durationSec}s`;
          }
        });

        startBtn.onclick = async () => {
          await recorder.start();
          startBtn.disabled = true;
          stopBtn.disabled = false;
          statusEl.textContent = "Đang ghi âm...";
        };

        stopBtn.onclick = () => {
          recorder.stop();
          startBtn.disabled = false;
          stopBtn.disabled = true;
        };

        submitBtn.onclick = async () => {
          const d = drafts[id];
          if (!d) return;
          submitBtn.disabled = true;
          statusEl.textContent = "Đang tải audio & AI chấm sơ bộ...";
          try {
            const path = `submissions/${id}/${user.id}/${Date.now()}.webm`;
            await uploadAudio(path, d.blob);

            let ai = {};
            try {
              ai = await callSpeakingAI({ blob: d.blob, assignment });
            } catch (e) {
              ai = { feedback: "AI tạm lỗi: " + e.message };
            }

            const { error } = await sb.from("speaking_submissions").insert({
              assignment_id: id,
              student_id: user.id,
              student_name: user.full_name || user.email,
              class_name: user.class_name || "",
              audio_path: path,
              audio_duration_sec: d.durationSec,
              ai_transcript: ai.transcript || "",
              ai_fc: ai.fc ?? null,
              ai_lr: ai.lr ?? null,
              ai_gra: ai.gra ?? null,
              ai_pr: ai.pr ?? null,
              ai_overall: ai.overall ?? null,
              ai_feedback: ai.feedback || "",
              ai_upgraded_sample: ai.upgraded_sample || "",
              status: "submitted"
            });
            if (error) throw error;
            statusEl.textContent = "Đã gửi bài thành công!";
            await this.renderStudentView(container, user);
          } catch (err) {
            statusEl.textContent = "Lỗi: " + err.message;
            submitBtn.disabled = false;
          }
        };
      });

      const { data: subs } = await sb
        .from("speaking_submissions")
        .select("*, speaking_assignments(title, part)")
        .eq("student_id", user.id)
        .order("submitted_at", { ascending: false });

      const myEl = container.querySelector("#spk-my-subs");
      const rows = await Promise.all(
        (subs || []).map(async (s) => {
          const studentUrl = await getAudioUrl(s.audio_path);
          const teacherUrl =
            s.status === "published" ? await getAudioUrl(s.teacher_audio_path) : "";
          return `
            <div style="border:1px solid #e5e7eb;padding:12px;margin:8px 0;border-radius:8px;">
              <strong>${s.speaking_assignments?.title || "Speaking"}</strong> — Trạng thái: <b>${s.status}</b>
              <div>Bài của bạn: <audio controls src="${studentUrl}"></audio></div>
              ${
                s.status === "published"
                  ? `
                  <p><b>Điểm GV:</b> FC ${s.final_fc} | LR ${s.final_lr} | GRA ${s.final_gra} | PR ${s.final_pr} | <b>Overall ${s.final_overall}</b></p>
                  <p><b>Nhận xét GV:</b> ${s.teacher_feedback || ""}</p>
                  ${teacherUrl ? `<div>Audio nhận xét của cô: <audio controls src="${teacherUrl}"></audio></div>` : ""}
                `
                  : "<p>Bài đang chờ giáo viên chấm & publish.</p>"
              }
            </div>`;
        })
      );
      myEl.innerHTML = rows.join("") || "<p>Chưa có bài nộp.</p>";
    },

    async renderAdminView(container, user) {
      const sb = getSupabase();
      container.innerHTML = `
        <div class="spk-admin">
          <h3>Giao đề Speaking (Part 1 / Part 2 / Part 3)</h3>
          <div style="display:grid;gap:8px;max-width:640px;">
            <input id="spk-title" placeholder="Tiêu đề đề bài" />
            <select id="spk-part">
              <option value="part1">Part 1</option>
              <option value="part2">Part 2</option>
              <option value="part3">Part 3</option>
            </select>
            <textarea id="spk-prompt" rows="3" placeholder="Câu hỏi / Cue card"></textarea>
            <textarea id="spk-hints" rows="2" placeholder="Gợi ý ý tưởng / từ vựng"></textarea>
            <input id="spk-req" placeholder="Yêu cầu (ví dụ: nói 1-2 phút, nêu ví dụ)" />
            <input id="spk-classes" placeholder="Lớp áp dụng (phân cách dấu phẩy, vd: IELTS K10-1, Eng_A2)" />
            <button id="spk-create-btn">Giao đề Speaking</button>
          </div>
          <hr/>
          <h3>Hàng đợi chấm Speaking</h3>
          <div id="spk-queue">Đang tải...</div>
          <div id="spk-grader" style="margin-top:16px;"></div>
        </div>
      `;

      container.querySelector("#spk-create-btn").onclick = async () => {
        const title = container.querySelector("#spk-title").value.trim();
        const part = container.querySelector("#spk-part").value;
        const prompt = container.querySelector("#spk-prompt").value.trim();
        const hints = container.querySelector("#spk-hints").value.trim();
        const requirements = container.querySelector("#spk-req").value.trim();
        const classes = container
          .querySelector("#spk-classes")
          .value.split(",")
          .map((x) => x.trim())
          .filter(Boolean);
        if (!title || !prompt) return alert("Nhập đủ Tiêu đề và Đề bài.");
        const { error } = await sb.from("speaking_assignments").insert({
          title,
          part,
          prompt,
          hints,
          requirements,
          target_classes: classes,
          created_by: user.id
        });
        if (error) return alert(error.message);
        alert("Đã giao đề Speaking!");
        await this.renderAdminView(container, user);
      };

      const { data: subs } = await sb
        .from("speaking_submissions")
        .select("*, speaking_assignments(title, part, prompt)")
        .order("submitted_at", { ascending: false });

      const qEl = container.querySelector("#spk-queue");
      qEl.innerHTML = (subs || [])
        .map(
          (s) => `
          <div style="border:1px solid #ddd;padding:8px;margin:6px 0;border-radius:6px;display:flex;justify-content:space-between;align-items:center;">
            <div>
              <b>${s.student_name || s.student_id}</b> (${s.class_name || "-"}) — ${s.speaking_assignments?.title || ""} [${s.status}]
            </div>
            <button class="spk-open-grade" data-id="${s.id}">Chấm</button>
          </div>`
        )
        .join("") || "<p>Chưa có bài nói nào.</p>";

      const graderEl = container.querySelector("#spk-grader");
      qEl.querySelectorAll(".spk-open-grade").forEach((btn) => {
        btn.onclick = async () => {
          const sub = (subs || []).find((x) => x.id === btn.dataset.id);
          if (!sub) return;
          const studentAudioUrl = await getAudioUrl(sub.audio_path);
          const existingTeacherUrl = await getAudioUrl(sub.teacher_audio_path);
          let teacherBlob = null;

          graderEl.innerHTML = `
            <div style="border:2px solid #2563eb;padding:14px;border-radius:8px;">
              <h4>Chấm bài: ${sub.student_name} — ${sub.speaking_assignments?.title || ""}</h4>
              <div>Nghe bài học sinh: <audio controls src="${studentAudioUrl}"></audio></div>
              <p><b>Transcript AI:</b> ${sub.ai_transcript || "(chưa có)"}</p>
              <p><b>AI gợi ý:</b> FC ${sub.ai_fc ?? "-"} | LR ${sub.ai_lr ?? "-"} | GRA ${sub.ai_gra ?? "-"} | PR ${sub.ai_pr ?? "-"} | Overall ${sub.ai_overall ?? "-"}</p>
              <p>${sub.ai_feedback || ""}</p>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0;">
                <input id="g-fc" type="number" step="0.5" min="0" max="9" value="${sub.final_fc ?? sub.ai_fc ?? ""}" placeholder="FC" />
                <input id="g-lr" type="number" step="0.5" min="0" max="9" value="${sub.final_lr ?? sub.ai_lr ?? ""}" placeholder="LR" />
                <input id="g-gra" type="number" step="0.5" min="0" max="9" value="${sub.final_gra ?? sub.ai_gra ?? ""}" placeholder="GRA" />
                <input id="g-pr" type="number" step="0.5" min="0" max="9" value="${sub.final_pr ?? sub.ai_pr ?? ""}" placeholder="PR" />
              </div>
              <textarea id="g-fb" rows="3" style="width:100%;" placeholder="Nhận xét của giáo viên">${sub.teacher_feedback || ""}</textarea>
              <div style="margin:8px 0;">
                <button id="t-rec-start">Ghi âm nhận xét</button>
                <button id="t-rec-stop" disabled>Dừng</button>
                <span id="t-rec-status"></span>
                <div id="t-rec-preview">${existingTeacherUrl ? `<audio controls src="${existingTeacherUrl}"></audio>` : ""}</div>
              </div>
              <button id="g-save">Lưu nháp</button>
              <button id="g-publish">Lưu & Publish cho HS</button>
            </div>
          `;

          const tRec = createRecorder({
            onStop({ blob, durationSec }) {
              teacherBlob = blob;
              graderEl.querySelector("#t-rec-status").textContent = `Đã ghi ${durationSec}s`;
              graderEl.querySelector("#t-rec-preview").innerHTML =
                `<audio controls src="${URL.createObjectURL(blob)}"></audio>`;
            }
          });
          graderEl.querySelector("#t-rec-start").onclick = async () => {
            await tRec.start();
            graderEl.querySelector("#t-rec-start").disabled = true;
            graderEl.querySelector("#t-rec-stop").disabled = false;
          };
          graderEl.querySelector("#t-rec-stop").onclick = () => {
            tRec.stop();
            graderEl.querySelector("#t-rec-start").disabled = false;
            graderEl.querySelector("#t-rec-stop").disabled = true;
          };

          const saveSub = async (publish) => {
            const fc = graderEl.querySelector("#g-fc").value;
            const lr = graderEl.querySelector("#g-lr").value;
            const gra = graderEl.querySelector("#g-gra").value;
            const pr = graderEl.querySelector("#g-pr").value;
            const overall = calcOverall(fc, lr, gra, pr);

            let teacherAudioPath = sub.teacher_audio_path || null;
            if (teacherBlob) {
              teacherAudioPath = `feedback/${sub.id}/${Date.now()}.webm`;
              await uploadAudio(teacherAudioPath, teacherBlob);
            }

            const payload = {
              assigned_teacher: user.full_name || user.email,
              final_fc: fc === "" ? null : Number(fc),
              final_lr: lr === "" ? null : Number(lr),
              final_gra: gra === "" ? null : Number(gra),
              final_pr: pr === "" ? null : Number(pr),
              final_overall: overall === "" ? null : Number(overall),
              teacher_feedback: graderEl.querySelector("#g-fb").value,
              teacher_audio_path: teacherAudioPath,
              status: publish ? "published" : "grading",
              published_at: publish ? new Date().toISOString() : sub.published_at
            };

            const { error } = await sb
              .from("speaking_submissions")
              .update(payload)
              .eq("id", sub.id);
            if (error) return alert(error.message);
            alert(publish ? "Đã Publish kết quả Speaking!" : "Đã lưu nháp!");
            await this.renderAdminView(container, user);
          };

          graderEl.querySelector("#g-save").onclick = () => saveSub(false);
          graderEl.querySelector("#g-publish").onclick = () => saveSub(true);
        };
      });
    }
  };
})();
