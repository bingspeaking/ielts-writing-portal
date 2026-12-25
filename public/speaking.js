(() => {
  const BUCKET = "speaking-audio";

  function getSupabase() {
    if (window.sb && typeof window.sb.from === "function") return window.sb;
    if (window.supabaseClient && typeof window.supabaseClient.from === "function") return window.supabaseClient;
    if (
      window.supabase &&
      typeof window.supabase.createClient === "function" &&
      window.SUPABASE_CONFIG?.url &&
      window.SUPABASE_CONFIG?.anonKey
    ) {
      window.sb = window.supabase.createClient(
        window.SUPABASE_CONFIG.url,
        window.SUPABASE_CONFIG.anonKey
      );
      return window.sb;
    }
    return null;
  }

  function calcOverall(fc, lr, gra, pr) {
    const vals = [fc, lr, gra, pr].map(Number).filter((n) => !Number.isNaN(n));
    if (vals.length !== 4) return "";
    return (Math.round(((vals.reduce((a, b) => a + b, 0) / 4) * 2)) / 2).toFixed(1);
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatStorageError(err) {
    const msg = String(err?.message || err || "");
    const lower = msg.toLowerCase();
    if (lower.includes("bucket not found")) {
      return `Bucket "${BUCKET}" chưa tồn tại trên Supabase Storage.`;
    }
    if (
      lower.includes("row-level security") ||
      lower.includes("permission denied") ||
      lower.includes("403") ||
      lower.includes("unauthorized")
    ) {
      return `Bị từ chối quyền trên bucket "${BUCKET}" (kiểm tra Storage RLS policy).`;
    }
    if (lower.includes("payload too large") || lower.includes("exceeded the maximum allowed size")) {
      return "File ghi âm vượt quá dung lượng cho phép của Supabase Storage. Hãy ghi âm ngắn hơn.";
    }
    return msg || "Lỗi tải file ghi âm.";
  }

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
    if (!sb) throw new Error("Chưa khởi tạo được Supabase client.");
    const { error } = await sb.storage.from(BUCKET).upload(path, blob, {
      contentType: blob.type || "audio/webm",
      upsert: true
    });
    if (error) throw new Error(formatStorageError(error));
    return path;
  }

  async function getAudioUrl(path) {
    if (!path) return "";
    const sb = getSupabase();
    if (!sb) return "";
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
    if (!error && data?.signedUrl) return data.signedUrl;
    const pub = sb.storage.from(BUCKET).getPublicUrl(path);
    return pub?.data?.publicUrl || "";
  }

  async function callSpeakingAI({ blob, assignment }) {
    const fd = new FormData();
    fd.append("audio", blob, "speaking.webm");
    fd.append("part", assignment?.part || "part1");
    fd.append("title", assignment?.title || "");
    fd.append("prompt", assignment?.prompt || "");
    fd.append("hints", assignment?.hints || "");
    fd.append("requirements", assignment?.requirements || "");

    const res = await fetch("/api/grade-speaking", { method: "POST", body: fd });
    const text = await res.text();
    let json = {};
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(text || "Phản hồi AI không hợp lệ");
    }
    if (!res.ok) throw new Error(json.error || "Lỗi chấm AI Speaking");
    return json;
  }

  function buildAttemptStats(subs) {
    const grouped = new Map();
    const sortedAsc = [...(subs || [])].sort(
      (a, b) => new Date(a.submitted_at || a.created_at || 0) - new Date(b.submitted_at || b.created_at || 0)
    );

    for (const s of sortedAsc) {
      const key = `${s.assignment_id || ""}::${s.student_id || s.student_name || ""}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(s);
    }

    const summaryRows = [];
    for (const [, list] of grouped.entries()) {
      const first = list[0];
      const latest = list[list.length - 1];
      const scores = list
        .map((x) => Number(x.final_overall ?? x.ai_overall))
        .filter((n) => !Number.isNaN(n));
      const best = scores.length ? Math.max(...scores) : null;
      const avg = scores.length
        ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1)
        : "-";

      summaryRows.push({
        assignment_id: first.assignment_id,
        assignment_title: first.speaking_assignments?.title || "Speaking",
        student_name: first.student_name || first.student_id || "Học sinh",
        class_name: first.class_name || "-",
        attempts: list.length,
        first_score: first.final_overall ?? first.ai_overall ?? "-",
        best_score: best !== null ? best.toFixed(1) : "-",
        latest_score: latest.final_overall ?? latest.ai_overall ?? "-",
        avg_score: avg,
        history: list.map((item, idx) => ({
          attempt: idx + 1,
          id: item.id,
          status: item.status,
          score: item.final_overall ?? item.ai_overall ?? "-",
          submitted_at: item.submitted_at || item.created_at || ""
        }))
      });
    }

    return summaryRows;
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
          <h3>Bài nói đã nộp & Kết quả (nghe lại & tiến bộ qua các lần)</h3>
          <div id="spk-progress"></div>
          <div id="spk-my-subs">Đang tải...</div>
        </div>
      `;

      const { data: allAssignments, error: assignErr } = await sb
        .from("speaking_assignments")
        .select("*")
        .order("created_at", { ascending: false });

      const listEl = container.querySelector("#spk-assignments");
      if (assignErr) {
        listEl.innerHTML = `<p style="color:#dc2626;">Lỗi tải đề: ${escapeHtml(assignErr.message)}</p>`;
      }

      const studentClass = String(user?.class_name || window.currentUser?.class_name || "").trim();
      const assignments = (allAssignments || []).filter((a) => {
        const targets = Array.isArray(a.target_classes) ? a.target_classes : [];
        if (!targets.length || !studentClass) return true;
        return targets.includes(studentClass);
      });

      listEl.innerHTML =
        assignments
          .map(
            (a) => `
          <div class="spk-card" data-id="${escapeHtml(a.id)}" style="border:1px solid #ddd;padding:12px;margin:8px 0;border-radius:8px;background:#fff;">
            <strong>[${escapeHtml((a.part || "").toUpperCase())}] ${escapeHtml(a.title)}</strong>
            <p style="white-space:pre-line;">${escapeHtml(a.prompt)}</p>
            ${a.hints ? `<p><em>Gợi ý:</em> ${escapeHtml(a.hints)}</p>` : ""}
            ${a.requirements ? `<p><em>Yêu cầu:</em> ${escapeHtml(a.requirements)}</p>` : ""}
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <button type="button" class="spk-rec-start" data-id="${escapeHtml(a.id)}">Bắt đầu ghi âm</button>
              <button type="button" class="spk-rec-stop" data-id="${escapeHtml(a.id)}" disabled>Dừng</button>
              <span class="spk-status" data-id="${escapeHtml(a.id)}"></span>
            </div>
            <div class="spk-preview" data-id="${escapeHtml(a.id)}"></div>
            <button type="button" class="spk-submit" data-id="${escapeHtml(a.id)}" style="display:none;margin-top:8px;">Gửi bài</button>
          </div>`
          )
          .join("") || "<p>Chưa có đề Speaking nào.</p>";

      const drafts = {};
      listEl.querySelectorAll(".spk-card").forEach((card) => {
        const id = card.dataset.id;
        const assignment = assignments.find((x) => x.id === id);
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
          try {
            await recorder.start();
            startBtn.disabled = true;
            stopBtn.disabled = false;
            statusEl.textContent = "Đang ghi âm...";
          } catch (e) {
            statusEl.textContent = "Lỗi micro: " + (e?.message || e);
          }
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
              class_name: studentClass,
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
            statusEl.textContent = "Lỗi: " + (err?.message || err);
            submitBtn.disabled = false;
          }
        };
      });

      const { data: subs } = await sb
        .from("speaking_submissions")
        .select("*, speaking_assignments(title, part)")
        .eq("student_id", user.id)
        .order("submitted_at", { ascending: false });

      const stats = buildAttemptStats(subs || []);
      const progEl = container.querySelector("#spk-progress");
      if (stats.length) {
        progEl.innerHTML = `
          <div style="overflow-x:auto;margin-bottom:12px;">
            <table style="width:100%;border-collapse:collapse;background:#fff;">
              <thead>
                <tr>
                  <th>Đề bài</th><th>Số lần</th><th>Lần 1</th><th>Cao nhất</th><th>Mới nhất</th><th>TB</th>
                </tr>
              </thead>
              <tbody>
                ${stats
                  .map(
                    (st) => `
                  <tr>
                    <td>${escapeHtml(st.assignment_title)}</td>
                    <td>${st.attempts}</td>
                    <td>${escapeHtml(st.first_score)}</td>
                    <td>${escapeHtml(st.best_score)}</td>
                    <td>${escapeHtml(st.latest_score)}</td>
                    <td>${escapeHtml(st.avg_score)}</td>
                  </tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        `;
      }

      const myEl = container.querySelector("#spk-my-subs");
      const rows = await Promise.all(
        (subs || []).map(async (s, idx) => {
          const attemptNo = (subs || []).length - idx;
          const studentUrl = await getAudioUrl(s.audio_path);
          const teacherUrl =
            s.status === "published" ? await getAudioUrl(s.teacher_audio_path) : "";
          return `
            <div style="border:1px solid #e5e7eb;padding:12px;margin:8px 0;border-radius:8px;background:#fff;">
              <strong>Lần ${attemptNo} — ${escapeHtml(s.speaking_assignments?.title || "Speaking")}</strong> — Trạng thái: <b>${escapeHtml(s.status)}</b>
              <div style="margin-top:6px;">Bài của bạn: ${studentUrl ? `<audio controls src="${escapeHtml(studentUrl)}"></audio>` : "<em>Không có audio</em>"}</div>
              ${
                s.status === "published"
                  ? `
                  <p><b>Điểm GV:</b> FC ${escapeHtml(s.final_fc)} | LR ${escapeHtml(s.final_lr)} | GRA ${escapeHtml(s.final_gra)} | PR ${escapeHtml(s.final_pr)} | <b>Overall ${escapeHtml(s.final_overall)}</b></p>
                  <p><b>Nhận xét GV:</b> ${escapeHtml(s.teacher_feedback || "")}</p>
                  ${teacherUrl ? `<div>Audio nhận xét của cô: <audio controls src="${escapeHtml(teacherUrl)}"></audio></div>` : ""}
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
      if (!sb) {
        container.innerHTML = "<p>Chưa khởi tạo được Supabase client (kiểm tra config.js).</p>";
        return;
      }

      container.innerHTML = `
        <div class="spk-admin">
          <div class="tabs" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
            <button type="button" id="spkTabAssign" class="active">Giao đề & Hàng đợi chấm</button>
            <button type="button" id="spkTabBank">Kho đề & Giao lại</button>
            <button type="button" id="spkTabStats">Thống kê đa lần</button>
          </div>

          <div id="spkPanelAssign">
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
              <div>
                <label for="spk-classes" style="display:block;font-weight:600;margin-bottom:4px;">Lớp áp dụng</label>
                <select id="spk-classes" multiple size="4" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:8px;"></select>
                <div style="display:flex;gap:8px;margin-top:6px;">
                  <button type="button" id="spk-select-all">Chọn tất cả lớp</button>
                  <button type="button" id="spk-clear-classes">Bỏ chọn</button>
                </div>
              </div>
              <button type="button" id="spk-create-btn" class="primary">Giao đề Speaking</button>
            </div>
            <hr/>
            <h3>Hàng đợi chấm Speaking</h3>
            <div id="spk-queue">Đang tải...</div>
            <div id="spk-grader" style="margin-top:16px;"></div>
          </div>


          <div id="spkPanelBank" class="hidden">
            <h3>Kho đề Speaking đã tạo & Giao lại cho lớp</h3>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;align-items:center;">
              <select id="spk-reassign-classes" multiple size="3" style="min-width:240px;padding:6px;border:1px solid #cbd5e1;border-radius:8px;"></select>
              <button type="button" id="spk-reassign-btn" class="primary">Giao lại đề đang chọn</button>
            </div>
            <div id="spk-bank-list">Đang tải kho đề...</div>
          </div>

          <div id="spkPanelStats" class="hidden">
            <h3>Thống kê điểm qua các lần nói của cùng 1 bài</h3>
            <div style="margin-bottom:10px;">
              <select id="spk-stats-filter" style="max-width:360px;padding:8px;border:1px solid #cbd5e1;border-radius:8px;">
                <option value="all">Tất cả đề Speaking</option>
              </select>
            </div>
            <div id="spk-stats-table">Đang tải thống kê...</div>
          </div>
        </div>
      `;

      const panels = {
        assign: container.querySelector("#spkPanelAssign"),
        bank: container.querySelector("#spkPanelBank"),
        stats: container.querySelector("#spkPanelStats")
      };
      const tabs = {
        assign: container.querySelector("#spkTabAssign"),
        bank: container.querySelector("#spkTabBank"),
        stats: container.querySelector("#spkTabStats")
      };
      const openSubTab = (key) => {
        Object.keys(panels).forEach((k) => {
          panels[k].classList.toggle("hidden", k !== key);
          tabs[k].classList.toggle("active", k === key);
        });
      };
      tabs.assign.onclick = () => openSubTab("assign");
      tabs.bank.onclick = () => openSubTab("bank");
      tabs.stats.onclick = () => openSubTab("stats");

      const { data: classesData } = await sb.from("classes").select("id, name").order("name");
      const classOptionsHtml = [
        `<option value="__ALL__">Tất cả lớp</option>`,
        ...(classesData || []).map((c) => {
          const name = String(c.name || "").trim();
          return `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`;
        })
      ].join("");

      const classSelect = container.querySelector("#spk-classes");
      const reassignSelect = container.querySelector("#spk-reassign-classes");
      classSelect.innerHTML = classOptionsHtml;
      reassignSelect.innerHTML = classOptionsHtml;

      container.querySelector("#spk-select-all").onclick = () => {
        Array.from(classSelect.options).forEach((o) => (o.selected = o.value !== "__ALL__"));
      };
      container.querySelector("#spk-clear-classes").onclick = () => {
        Array.from(classSelect.options).forEach((o) => (o.selected = false));
      };

      container.querySelector("#spk-create-btn").onclick = async () => {
        const title = container.querySelector("#spk-title").value.trim();
        const part = container.querySelector("#spk-part").value;
        const prompt = container.querySelector("#spk-prompt").value.trim();
        const hints = container.querySelector("#spk-hints").value.trim();
        const requirements = container.querySelector("#spk-req").value.trim();
        const selected = Array.from(classSelect.selectedOptions).map((o) => o.value).filter(Boolean);
        const classes = selected.includes("__ALL__") ? [] : selected;

        if (!title || !prompt) return alert("Nhập đủ Tiêu đề và Đề bài.");
        if (!selected.length) return alert("Chọn ít nhất một lớp hoặc 'Tất cả lớp'.");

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

      const { data: assignments } = await sb
        .from("speaking_assignments")
        .select("*")
        .order("created_at", { ascending: false });

      const bankEl = container.querySelector("#spk-bank-list");
      bankEl.innerHTML =
        (assignments || [])
          .map(
            (a) => `
          <div style="border:1px solid #e5e7eb;padding:10px;margin:6px 0;border-radius:8px;background:#fff;display:flex;gap:10px;align-items:flex-start;">
            <input type="radio" name="spkBankPick" value="${escapeHtml(a.id)}" style="width:auto;margin-top:4px;" />
            <div>
              <strong>[${escapeHtml((a.part || "").toUpperCase())}] ${escapeHtml(a.title)}</strong>
              <div class="muted">Lớp đang giao: ${escapeHtml((a.target_classes || []).join(", ") || "Tất cả lớp")}</div>
              <div style="margin-top:4px;">${escapeHtml(a.prompt || "")}</div>
            </div>
          </div>`
          )
          .join("") || "<p>Chưa có đề nào.</p>";

      container.querySelector("#spk-reassign-btn").onclick = async () => {
        const picked = container.querySelector('input[name="spkBankPick"]:checked')?.value;
        if (!picked) return alert("Hãy chọn 1 đề trong kho đề.");
        const selected = Array.from(reassignSelect.selectedOptions).map((o) => o.value).filter(Boolean);
        if (!selected.length) return alert("Hãy chọn lớp để giao lại.");
        const targetClasses = selected.includes("__ALL__") ? [] : selected;

        const { error } = await sb
          .from("speaking_assignments")
          .update({ target_classes: targetClasses })
          .eq("id", picked);
        if (error) return alert(error.message);
        alert("Đã giao lại đề Speaking!");
        await this.renderAdminView(container, user);
      };

      const { data: subs } = await sb
        .from("speaking_submissions")
        .select("*, speaking_assignments(title, part, prompt, hints, requirements)")
        .order("submitted_at", { ascending: false });

      const qEl = container.querySelector("#spk-queue");
      qEl.innerHTML =
        (subs || [])
          .map(
            (s) => `
          <div style="border:1px solid #ddd;padding:8px;margin:6px 0;border-radius:6px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;background:#fff;">
            <div>
              <b>${escapeHtml(s.student_name || s.student_id)}</b> (${escapeHtml(s.class_name || "-")}) — ${escapeHtml(s.speaking_assignments?.title || "")} [${escapeHtml(s.status)}]
            </div>
            <button type="button" class="spk-open-grade" data-id="${escapeHtml(s.id)}">Chấm / Nghe lại</button>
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
            <div style="border:2px solid #2563eb;padding:14px;border-radius:8px;background:#fff;">
              <h4>Chấm bài: ${escapeHtml(sub.student_name)} — ${escapeHtml(sub.speaking_assignments?.title || "")}</h4>
              <div>Nghe bài học sinh: ${studentAudioUrl ? `<audio controls src="${escapeHtml(studentAudioUrl)}"></audio>` : "<em>Không có audio</em>"}</div>

              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0;">
                <button type="button" id="spk-rerun-ai">Chấm lại bằng AI (Script + Điểm)</button>
                <span id="spk-ai-msg" style="font-size:13px;color:#334155;"></span>
              </div>

              <p id="spk-ai-summary"><b>AI gợi ý:</b> FC ${escapeHtml(sub.ai_fc ?? "-")} | LR ${escapeHtml(sub.ai_lr ?? "-")} | GRA ${escapeHtml(sub.ai_gra ?? "-")} | PR ${escapeHtml(sub.ai_pr ?? "-")} | Overall ${escapeHtml(sub.ai_overall ?? "-")}</p>

              <label style="display:block;font-weight:600;margin-top:6px;">Script / Transcript (có thể sửa)</label>
              <textarea id="g-transcript" rows="4" style="width:100%;">${escapeHtml(sub.ai_transcript || "")}</textarea>

              <label style="display:block;font-weight:600;margin-top:6px;">Bản nâng cấp mẫu (AI)</label>
              <textarea id="g-sample" rows="3" style="width:100%;">${escapeHtml(sub.ai_upgraded_sample || "")}</textarea>

              <div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0;">
                <input id="g-fc" type="number" step="0.5" min="0" max="9" value="${escapeHtml(sub.final_fc ?? sub.ai_fc ?? "")}" placeholder="FC" />
                <input id="g-lr" type="number" step="0.5" min="0" max="9" value="${escapeHtml(sub.final_lr ?? sub.ai_lr ?? "")}" placeholder="LR" />
                <input id="g-gra" type="number" step="0.5" min="0" max="9" value="${escapeHtml(sub.final_gra ?? sub.ai_gra ?? "")}" placeholder="GRA" />
                <input id="g-pr" type="number" step="0.5" min="0" max="9" value="${escapeHtml(sub.final_pr ?? sub.ai_pr ?? "")}" placeholder="PR" />
              </div>

              <label style="display:block;font-weight:600;margin-top:6px;">Nhận xét của giáo viên</label>
              <textarea id="g-fb" rows="3" style="width:100%;" placeholder="Nhận xét của giáo viên">${escapeHtml(sub.teacher_feedback || sub.ai_feedback || "")}</textarea>

              <div style="margin:8px 0;">
                <button type="button" id="t-rec-start">Ghi âm nhận xét</button>
                <button type="button" id="t-rec-stop" disabled>Dừng</button>
                <span id="t-rec-status"></span>
                <div id="t-rec-preview">${existingTeacherUrl ? `<audio controls src="${escapeHtml(existingTeacherUrl)}"></audio>` : ""}</div>
              </div>
              <button type="button" id="g-save">Lưu nháp</button>
              <button type="button" id="g-publish" class="primary">Lưu & Publish cho HS</button>
            </div>
          `;

          const aiBtn = graderEl.querySelector("#spk-rerun-ai");
          const transcriptBox = graderEl.querySelector("#g-transcript");
          const sampleBox = graderEl.querySelector("#g-sample");
          const aiMsg = graderEl.querySelector("#spk-ai-msg");
          const aiSummary = graderEl.querySelector("#spk-ai-summary");

          if (aiBtn) {
            aiBtn.onclick = async () => {
              if (!studentAudioUrl) {
                aiMsg.textContent = "Không tìm thấy audio của học sinh để chấm lại.";
                return;
              }
              aiBtn.disabled = true;
              aiMsg.textContent = "Đang tải audio & gọi AI chấm...";
              try {
                const audioRes = await fetch(studentAudioUrl);
                if (!audioRes.ok) throw new Error("Không tải được file audio.");
                const audioBlob = await audioRes.blob();

                const data = await callSpeakingAI({
                  blob: audioBlob,
                  assignment: sub.speaking_assignments
                });

                if (transcriptBox) transcriptBox.value = data.transcript || "";
                if (sampleBox) sampleBox.value = data.upgraded_sample || "";

                if (data.fc != null) graderEl.querySelector("#g-fc").value = data.fc;
                if (data.lr != null) graderEl.querySelector("#g-lr").value = data.lr;
                if (data.gra != null) graderEl.querySelector("#g-gra").value = data.gra;
                if (data.pr != null) graderEl.querySelector("#g-pr").value = data.pr;

                const fbBox = graderEl.querySelector("#g-fb");
                if (fbBox && data.feedback) fbBox.value = data.feedback;

                if (aiSummary) {
                  aiSummary.innerHTML = `<b>AI gợi ý:</b> FC ${escapeHtml(data.fc ?? "-")} | LR ${escapeHtml(data.lr ?? "-")} | GRA ${escapeHtml(data.gra ?? "-")} | PR ${escapeHtml(data.pr ?? "-")} | Overall ${escapeHtml(data.overall ?? "-")}`;
                }

                await sb
                  .from("speaking_submissions")
                  .update({
                    ai_transcript: data.transcript || "",
                    ai_fc: data.fc ?? null,
                    ai_lr: data.lr ?? null,
                    ai_gra: data.gra ?? null,
                    ai_pr: data.pr ?? null,
                    ai_overall: data.overall ?? null,
                    ai_feedback: data.feedback || "",
                    ai_upgraded_sample: data.upgraded_sample || ""
                  })
                  .eq("id", sub.id);

                aiMsg.textContent = `AI đã chấm xong (Overall gợi ý: ${data.overall ?? "-"}).`;
              } catch (e) {
                aiMsg.textContent = "Lỗi AI: " + (e?.message || e);
              } finally {
                aiBtn.disabled = false;
              }
            };
          }

          const tRec = createRecorder({
            onStop({ blob, durationSec }) {
              teacherBlob = blob;
              graderEl.querySelector("#t-rec-status").textContent = `Đã ghi ${durationSec}s`;
              graderEl.querySelector("#t-rec-preview").innerHTML =
                `<audio controls src="${URL.createObjectURL(blob)}"></audio>`;
            }
          });
          graderEl.querySelector("#t-rec-start").onclick = async () => {
            try {
              await tRec.start();
              graderEl.querySelector("#t-rec-start").disabled = true;
              graderEl.querySelector("#t-rec-stop").disabled = false;
            } catch (e) {
              graderEl.querySelector("#t-rec-status").textContent = "Lỗi micro: " + (e?.message || e);
            }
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
              ai_transcript: graderEl.querySelector("#g-transcript")?.value ?? sub.ai_transcript ?? "",
              ai_upgraded_sample: graderEl.querySelector("#g-sample")?.value ?? sub.ai_upgraded_sample ?? "",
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

      const statsFilter = container.querySelector("#spk-stats-filter");
      statsFilter.innerHTML =
        `<option value="all">Tất cả đề Speaking</option>` +
        (assignments || [])
          .map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.title)}</option>`)
          .join("");

      const allStats = buildAttemptStats(subs || []);
      const statsTableEl = container.querySelector("#spk-stats-table");

      const renderStatsTable = () => {
        const pickedId = statsFilter.value;
        const rows = pickedId === "all" ? allStats : allStats.filter((r) => r.assignment_id === pickedId);
        if (!rows.length) {
          statsTableEl.innerHTML = "<p>Chưa có dữ liệu thống kê.</p>";
          return;
        }
        statsTableEl.innerHTML = `
          <div style="overflow-x:auto;">
            <table style="width:100%;border-collapse:collapse;background:#fff;">
              <thead>
                <tr>
                  <th>Học sinh</th><th>Lớp</th><th>Đề bài</th><th>Số lần</th>
                  <th>Lần 1</th><th>Cao nhất</th><th>Mới nhất</th><th>TB</th><th>Chi tiết các lần</th>
                </tr>
              </thead>
              <tbody>
                ${rows
                  .map(
                    (r) => `
                  <tr>
                    <td>${escapeHtml(r.student_name)}</td>
                    <td>${escapeHtml(r.class_name)}</td>
                    <td>${escapeHtml(r.assignment_title)}</td>
                    <td>${r.attempts}</td>
                    <td>${escapeHtml(r.first_score)}</td>
                    <td>${escapeHtml(r.best_score)}</td>
                    <td>${escapeHtml(r.latest_score)}</td>
                    <td>${escapeHtml(r.avg_score)}</td>
                    <td>${r.history.map((h) => `L${h.attempt}: ${escapeHtml(h.score)} (${escapeHtml(h.status)})`).join(" | ")}</td>
                  </tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        `;
      };

      statsFilter.onchange = renderStatsTable;
      renderStatsTable();
    }
  };
})();
