const sb = window.supabase.createClient(
  window.SUPABASE_CONFIG.url,
  window.SUPABASE_CONFIG.anonKey
);

let currentProfile = null;
let assignments = [];
let tabSwitchCount = 0;
let tabAwaySeconds = 0;
let awayStart = null;

function stripVietnamese(str) {
  return (str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/\s+/g, " ")
    .trim();
}

function toVirtualEmail(username) {
  const raw = (username || "").trim().toLowerCase();
  if (raw.includes("@")) return raw;
  const clean = stripVietnamese(raw).replace(/[^a-z0-9._-]/g, "_");
  return `${clean}@${window.SUPABASE_CONFIG.virtualDomain || "cobinh.com"}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function previewUsername() {
  const regSel = document.getElementById("regClass");
  const cls = regSel && regSel.value ? regSel.selectedOptions[0]?.textContent || "" : "";
  const name = stripVietnamese(document.getElementById("regFullName")?.value || "");
  const target = document.getElementById("regUsernamePreview");
  if (target) {
    target.textContent = cls && name ? `${cls}_${name}` : "-";
  }
}

function checkPasswordMatch() {
  const pw = document.getElementById("regPassword")?.value || "";
  const confirmPw = document.getElementById("regPasswordConfirm")?.value || "";
  const msg = document.getElementById("regPasswordMatchMsg");
  if (!msg) return true;

  if (!confirmPw) {
    msg.textContent = "";
    msg.style.color = "";
    return false;
  }
  if (pw === confirmPw) {
    msg.textContent = "Mật khẩu khớp.";
    msg.style.color = "#15803d";
    return true;
  }
  msg.textContent = "Mật khẩu nhập lại chưa khớp.";
  msg.style.color = "#b91c1c";
  return false;
}

function toggleTask1ImageField() {
  const taskType = document.getElementById("newTaskType")?.value;
  const box = document.getElementById("task1ImageBox");
  const fileInput = document.getElementById("newImageFile");
  const preview = document.getElementById("newImagePreview");
  const isTask1 = taskType === "task1";

  if (box) box.classList.toggle("hidden", !isTask1);
  if (!isTask1) {
    if (fileInput) fileInput.value = "";
    if (preview) {
      preview.src = "";
      preview.classList.add("hidden");
    }
  }
}

function previewAssignmentImage() {
  const fileInput = document.getElementById("newImageFile");
  const preview = document.getElementById("newImagePreview");
  const file = fileInput?.files?.[0];
  if (!preview) return;

  if (!file) {
    preview.src = "";
    preview.classList.add("hidden");
    return;
  }
  preview.src = URL.createObjectURL(file);
  preview.classList.remove("hidden");
}

function switchAuthTab(tab) {
  document.getElementById("loginForm").classList.toggle("hidden", tab !== "login");
  document.getElementById("registerForm").classList.toggle("hidden", tab !== "register");
  document.getElementById("tabLogin").classList.toggle("active", tab === "login");
  document.getElementById("tabRegister").classList.toggle("active", tab === "register");
  setAuthMsg("");
}

async function initClasses() {
  const regSel = document.getElementById("regClass");
  const multiSel = document.getElementById("newClasses");

  if (!window.SUPABASE_CONFIG?.url || !window.SUPABASE_CONFIG?.anonKey) {
    setAuthMsg("Thiếu cấu hình Supabase trong config.js.");
    return;
  }

  const { data, error } = await sb
    .from("classes")
    .select("id,name")
    .order("name");

  if (error) {
    setAuthMsg("Không tải được danh sách lớp: " + error.message);
    return;
  }

  if (regSel) {
    regSel.innerHTML = '<option value="">-- Chọn lớp --</option>';
    (data || []).forEach((c) => regSel.add(new Option(c.name, c.id)));
    regSel.onchange = previewUsername;
  }

  if (multiSel) {
    multiSel.innerHTML = "";
    (data || []).forEach((c) => multiSel.add(new Option(c.name, c.id)));
  }

  if (!data || data.length === 0) {
    setAuthMsg("Chưa có lớp học nào trong cơ sở dữ liệu.");
  }

  previewUsername();
}

async function login() {
  const username = document.getElementById("loginUsername").value.trim();
  const password = document.getElementById("loginPassword").value;
  if (!username || !password) {
    return setAuthMsg("Vui lòng nhập đầy đủ username và mật khẩu.");
  }

  const { error } = await sb.auth.signInWithPassword({
    email: toVirtualEmail(username),
    password
  });
  if (error) return setAuthMsg("Đăng nhập thất bại: " + error.message);
  await loadSession();
}

async function registerStudent() {
  const regSel = document.getElementById("regClass");
  const classId = regSel.value;
  const className = classId ? regSel.selectedOptions[0]?.textContent || "" : "";
  const fullName = document.getElementById("regFullName").value.trim();
  const password = document.getElementById("regPassword").value;
  const passwordConfirm = document.getElementById("regPasswordConfirm")?.value || "";

  if (!classId) return setAuthMsg("Vui lòng chọn lớp.");
  if (!fullName || password.length < 6) {
    return setAuthMsg("Nhập đủ họ tên và mật khẩu (ít nhất 6 ký tự).");
  }
  if (password !== passwordConfirm) {
    checkPasswordMatch();
    return setAuthMsg("Mật khẩu nhập lại không khớp.");
  }

  const username = `${className}_${stripVietnamese(fullName)}`;
  const { data, error } = await sb.auth.signUp({
    email: toVirtualEmail(username),
    password
  });
  if (error) return setAuthMsg("Lỗi đăng ký: " + error.message);

  if (data.user) {
    const { error: pErr } = await sb.from("profiles").insert({
      id: data.user.id,
      username,
      display_name: fullName,
      role: "student",
      class_id: classId,
      status: "pending"
    });
    if (pErr) return setAuthMsg("Lỗi tạo hồ sơ: " + pErr.message);
  }

  document.getElementById("regPassword").value = "";
  if (document.getElementById("regPasswordConfirm")) {
    document.getElementById("regPasswordConfirm").value = "";
  }
  checkPasswordMatch();
  setAuthMsg(`Đã gửi đăng ký (${username}). Vui lòng chờ Admin duyệt.`);
}

async function loadSession() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return;

  const { data: profile, error } = await sb
    .from("profiles")
    .select("*, classes(name)")
    .eq("id", session.user.id)
    .single();

  if (error || !profile) return setAuthMsg("Không tìm thấy hồ sơ tài khoản.");
  if (profile.role === "student" && profile.status !== "approved") {
    await sb.auth.signOut();
    return setAuthMsg(`Tài khoản đang ở trạng thái: ${profile.status}. Chờ Admin duyệt.`);
  }

  currentProfile = profile;
  document.getElementById("authSection").classList.add("hidden");
  document.getElementById("appSection").classList.remove("hidden");
  document.getElementById("userBar").classList.remove("hidden");
  document.getElementById("displayNameBadge").textContent =
    `${profile.display_name} (${profile.role}${profile.classes?.name ? " - " + profile.classes.name : ""})`;

  const isStudent = profile.role === "student";
  const isStaff = ["admin", "moderator"].includes(profile.role);

  // Admin/Moderator không cần giao diện làm bài & thống kê học sinh
  document.getElementById("navWriting")?.classList.toggle("hidden", !isStudent);
  document.getElementById("navStats")?.classList.toggle("hidden", !isStudent);
  document.getElementById("navStaff")?.classList.toggle("hidden", !isStaff);
  document.getElementById("navAdmin")?.classList.toggle("hidden", profile.role !== "admin");

  if (isStudent) {
    switchNav("writing");
    await loadAssignments();
    await loadRecentStats();
  } else {
    switchNav("staff");
    toggleTask1ImageField();
    await loadAssignments();
    if (profile.role === "admin") await loadProfiles();
  }
}

function switchNav(view) {
  if (currentProfile && currentProfile.role !== "student" && (view === "writing" || view === "stats")) {
    view = "staff";
  }
  ["writing", "stats", "staff", "admin"].forEach((v) => {
    const cap = v[0].toUpperCase() + v.slice(1);
    document.getElementById("view" + cap)?.classList.toggle("hidden", v !== view);
    document.getElementById("nav" + cap)?.classList.toggle("active", v === view);
  });
}

function updateWordCount() {
  const text = document.getElementById("essayInput").value.trim();
  document.getElementById("wordCount").textContent = text ? text.split(/\s+/).length : 0;
}

document.addEventListener("visibilitychange", () => {
  if (!currentProfile || currentProfile.role !== "student") return;
  if (document.hidden) {
    tabSwitchCount += 1;
    awayStart = Date.now();
  } else if (awayStart) {
    tabAwaySeconds += Math.round((Date.now() - awayStart) / 1000);
    awayStart = null;
  }
  document.getElementById("tabCount").textContent = tabSwitchCount;
  document.getElementById("tabSeconds").textContent = tabAwaySeconds;
});

async function loadAssignments() {
  const { data } = await sb
    .from("assignments")
    .select("*")
    .order("created_at", { ascending: false });
  assignments = data || [];
  const sel = document.getElementById("assignmentSelect");
  if (!sel) return;
  sel.innerHTML = "";
  assignments.forEach((a) => {
    sel.add(new Option(`${a.title} (${(a.task_type || "").toUpperCase()})`, a.id));
  });
  if (assignments.length) await loadSelectedAssignment();
}

async function loadSelectedAssignment() {
  const id = document.getElementById("assignmentSelect").value;
  const a = assignments.find((x) => x.id === id);
  if (!a) return;

  document.getElementById("assignTitle").textContent = a.title;
  document.getElementById("assignPrompt").textContent = a.prompt;
  document.getElementById("assignHints").textContent = a.hints || "Không có";
  document.getElementById("assignReq").textContent = a.requirements || "Không có";

  const imgEl = document.getElementById("assignImage");
  if (imgEl) {
    if (a.image_url) {
      imgEl.src = a.image_url;
      imgEl.classList.remove("hidden");
    } else {
      imgEl.src = "";
      imgEl.classList.add("hidden");
    }
  }

  if (currentProfile?.class_id) {
    const { data: stats } = await sb.rpc("get_class_stats", {
      p_assignment_id: a.id,
      p_class_id: currentProfile.class_id
    });
    const row = stats?.[0];
    document.getElementById("classStatsBox").textContent = row && row.total_graded > 0
      ? `TB: ${row.avg_score} | Cao nhất: ${row.max_score} | Thấp nhất: ${row.min_score} (${row.total_graded} bài đã publish)`
      : "Chưa có thống kê lớp cho đề này.";
  }
}

async function saveSubmission(status) {
  const assignmentId = document.getElementById("assignmentSelect").value;
  const content = document.getElementById("essayInput").value;
  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;

  const { error } = await sb.from("submissions").upsert({
    assignment_id: assignmentId,
    student_id: currentProfile.id,
    class_id: currentProfile.class_id,
    content,
    word_count: wordCount,
    status,
    tab_switch_count: tabSwitchCount,
    tab_away_seconds: tabAwaySeconds,
    submitted_at: status === "submitted" ? new Date().toISOString() : null,
    updated_at: new Date().toISOString()
  }, { onConflict: "assignment_id,student_id" });

  document.getElementById("subStatus").textContent = error
    ? "Lỗi: " + error.message
    : status === "submitted" ? "Đã nộp bài!" : "Đã lưu nháp.";

  await loadRecentStats();
  if (status === "submitted") switchNav("stats");
}

async function loadRecentStats() {
  const { data } = await sb
    .from("submissions")
    .select("*, assignments(title)")
    .eq("student_id", currentProfile.id)
    .order("updated_at", { ascending: false })
    .limit(5);

  const tbody = document.getElementById("recentTable");
  if (!tbody) return;
  tbody.innerHTML = "";
  (data || []).forEach((s) => {
    const pub = s.status === "published";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(s.assignments?.title || "")}</td>
      <td>${pub ? (s.final_tr ?? "-") : "-"}</td>
      <td>${pub ? (s.final_cc ?? "-") : "-"}</td>
      <td>${pub ? (s.final_lr ?? "-") : "-"}</td>
      <td>${pub ? (s.final_gra ?? "-") : "-"}</td>
      <td><strong>${pub ? (s.final_overall ?? "-") : "-"}</strong></td>
      <td>${escapeHtml(s.status)}</td>
    `;
    tbody.appendChild(tr);
  });

  const latestPub = (data || []).find((s) => s.status === "published");
  document.getElementById("publishedFeedbackBox").innerHTML = latestPub
    ? `<p><strong>Nhận xét:</strong> ${escapeHtml(latestPub.teacher_feedback || "")}</p>
       <p><strong>Điểm tiến bộ:</strong> ${escapeHtml(latestPub.strengths || "")} | <strong>Điểm yếu tồn tại:</strong> ${escapeHtml(latestPub.weaknesses || "")}</p>
       <div style="white-space:pre-line;">${escapeHtml(latestPub.final_upgraded_essay || "")}</div>`
    : "Chưa có bài được publish.";
}

async function uploadTask1Image(file) {
  const ext = (file.name.split(".").pop() || "png").toLowerCase().replace(/[^a-z0-9]/g, "");
  const path = `task1/${currentProfile.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

  const { error } = await sb.storage
    .from("assignment-images")
    .upload(path, file, { cacheControl: "3600", upsert: false });

  if (error) throw new Error("Lỗi tải ảnh: " + error.message);

  const { data } = sb.storage.from("assignment-images").getPublicUrl(path);
  return data.publicUrl;
}

async function createAssignment() {
  const taskType = document.getElementById("newTaskType").value;
  const title = document.getElementById("newTitle").value.trim();
  const prompt = document.getElementById("newPrompt").value.trim();
  const hints = document.getElementById("newHints").value.trim();
  const requirements = document.getElementById("newReq").value.trim();
  const selectedClasses = [...document.getElementById("newClasses").selectedOptions].map((o) => o.value);
  const file = document.getElementById("newImageFile")?.files?.[0];

  if (!title || !prompt) return alert("Vui lòng nhập đủ Tiêu đề và Đề bài.");
  if (taskType === "task1" && !file) {
    return alert("Đề Task 1 cần tải ảnh lên (graph, chart, map hoặc process).");
  }

  let imageUrl = null;
  if (taskType === "task1" && file) {
    try {
      imageUrl = await uploadTask1Image(file);
    } catch (err) {
      return alert(err.message);
    }
  }

  const { data, error } = await sb.from("assignments").insert({
    skill: "writing",
    task_type: taskType,
    title,
    prompt,
    hints,
    requirements,
    image_url: imageUrl,
    created_by: currentProfile.id
  }).select().single();
  if (error) return alert("Lỗi tạo đề: " + error.message);

  if (selectedClasses.length) {
    await sb.from("assignment_classes").insert(
      selectedClasses.map((class_id) => ({ assignment_id: data.id, class_id }))
    );
  }

  document.getElementById("newTitle").value = "";
  document.getElementById("newPrompt").value = "";
  document.getElementById("newHints").value = "";
  document.getElementById("newReq").value = "";
  if (document.getElementById("newImageFile")) document.getElementById("newImageFile").value = "";
  previewAssignmentImage();

  alert("Đã giao bài!");
  await loadAssignments();
}

async function addClass() {
  const name = document.getElementById("newClassName").value.trim();
  if (!name) return;
  const { error } = await sb.from("classes").insert({ name });
  if (error) return alert(error.message);
  document.getElementById("newClassName").value = "";
  await initClasses();
  alert("Đã thêm lớp!");
}

async function loadProfiles() {
  const { data } = await sb
    .from("profiles")
    .select("*, classes(name)")
    .order("created_at", { ascending: false });

  const tbody = document.getElementById("profilesTable");
  tbody.innerHTML = "";
  (data || []).forEach((p) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(p.username)}</td>
      <td>${escapeHtml(p.display_name)}</td>
      <td>${escapeHtml(p.role)}</td>
      <td>${escapeHtml(p.classes?.name || "-")}</td>
      <td>${escapeHtml(p.status)}</td>
      <td>
        ${p.status === "pending" ? `<button onclick="setProfileStatus('${p.id}','approved')">Duyệt</button>` : ""}
        <button class="danger" onclick="alert('Sẽ nối Edge Function admin-user-ops ở bước sau')">Reset/Xóa</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function setProfileStatus(id, status) {
  await sb.from("profiles").update({ status }).eq("id", id);
  await loadProfiles();
}

async function openPasswordModal() {
  const nextPw = prompt("Nhập mật khẩu mới (ít nhất 6 ký tự):");
  if (!nextPw || nextPw.length < 6) return;
  const { error } = await sb.auth.updateUser({ password: nextPw });
  alert(error ? "Lỗi: " + error.message : "Đã đổi mật khẩu thành công.");
}

async function signOut() {
  await sb.auth.signOut();
  location.reload();
}

function setAuthMsg(msg) {
  const el = document.getElementById("authMsg");
  if (el) el.textContent = msg;
}

document.getElementById("regPassword")?.addEventListener("input", checkPasswordMatch);
document.getElementById("newTaskType")?.addEventListener("change", toggleTask1ImageField);

initClasses();
loadSession();
